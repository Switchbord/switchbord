#!/usr/bin/env node
/**
 * Smoke test of the built Lambda bundle (dist/handler.mjs) on plain Node, with
 * NO network egress (ADR Q §3.4; BORD-1110):
 *   - every DNS lookup and socket connect to a non-loopback host is refused;
 *   - every HTTPS request to *.amazonaws.com is rerouted to a local plaintext
 *     fake of Secrets Manager, S3 and SQS (nothing else is reachable);
 *   - the AWS credentials are random dummies and the config files are absent.
 * It proves that the bundled SDK clients serialise, sign and parse real wire
 * requests in ESM, and that the handler's happy and reject paths work.
 *
 *   node scripts/smoke-bundle.mjs [--dist <dir>]      (pnpm --filter ingress smoke)
 */
import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import dns from "node:dns";
import { existsSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);
const REGION = "eu-south-1";
const BUCKET = "sb12-webhook-raw-smoke";
const QUEUE_URL = `https://sqs.${REGION}.amazonaws.com/000000000000/sb12-ingest-smoke`;
const SECRET_ID = `arn:aws:secretsmanager:${REGION}:000000000000:secret:sb12/ingress/meta-webhook-Sm0ke1`;

const args = process.argv.slice(2);
const dist =
	args[0] === "--dist" && args[1] ? resolve(args[1]) : join(appDir, "dist");
const bundlePath = join(dist, "handler.mjs");
if (!existsSync(bundlePath)) {
	console.error(`smoke: ${bundlePath} is missing; run the build first`);
	process.exit(1);
}

// ── 1. Egress guard (installed before anything can open a socket) ───────────
const blocked = [];
const blockedError = (host) => {
	blocked.push(String(host));
	return Object.assign(new Error(`smoke: egress blocked (${host})`), {
		code: "ENOTFOUND",
	});
};
const realLookup = dns.lookup;
dns.lookup = function lookup(hostname, ...rest) {
	if (LOOPBACK.has(hostname)) return realLookup.call(this, hostname, ...rest);
	const callback = rest[rest.length - 1];
	const error = blockedError(hostname);
	if (typeof callback !== "function") throw error;
	process.nextTick(callback, error);
	return {};
};
dns.promises.lookup = async (hostname) => {
	throw blockedError(hostname);
};
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...connectArgs) {
	const first = Array.isArray(connectArgs[0])
		? connectArgs[0][0]
		: connectArgs[0];
	const options =
		typeof first === "object" && first !== null
			? first
			: {
					host:
						typeof connectArgs[1] === "string" ? connectArgs[1] : "localhost",
				};
	if (
		options.path === undefined &&
		!LOOPBACK.has(options.host ?? "localhost")
	) {
		throw blockedError(options.host);
	}
	return realConnect.apply(this, connectArgs);
};
globalThis.fetch = async () => {
	throw blockedError("fetch");
};

// ── 2. Local fake AWS (plaintext loopback) ──────────────────────────────────
const newKey = (id) => ({
	id,
	appSecret: randomBytes(24).toString("hex"),
	verifyToken: randomBytes(18).toString("base64url"),
});
const keySet = {
	version: 1,
	keys: [newKey("platform"), newKey(`ws:${randomUUID()}`)],
};
const seen = { secrets: [], puts: [], sends: [], other: [] };
const isSigned = (req) =>
	String(req.headers.authorization ?? "").startsWith("AWS4-HMAC-SHA256 ");

const server = http.createServer(async (req, res) => {
	const chunks = [];
	for await (const chunk of req) chunks.push(chunk);
	const body = Buffer.concat(chunks);
	const host = String(req.headers["x-smoke-original-host"] ?? "");
	const target = String(req.headers["x-amz-target"] ?? "");
	if (
		host === `secretsmanager.${REGION}.amazonaws.com` &&
		target === "secretsmanager.GetSecretValue"
	) {
		const input = JSON.parse(body.toString("utf8"));
		seen.secrets.push({ input, signed: isSigned(req) });
		res.writeHead(200, { "content-type": "application/x-amz-json-1.1" });
		res.end(
			JSON.stringify({
				ARN: input.SecretId,
				Name: "sb12/ingress/meta-webhook",
				SecretString: JSON.stringify(keySet),
				VersionId: randomUUID(),
				VersionStages: ["AWSCURRENT"],
				CreatedDate: 1763460000,
			}),
		);
		return;
	}
	if (
		host === `sqs.${REGION}.amazonaws.com` &&
		target === "AmazonSQS.SendMessage"
	) {
		const input = JSON.parse(body.toString("utf8"));
		seen.sends.push({ input, signed: isSigned(req) });
		res.writeHead(200, { "content-type": "application/x-amz-json-1.0" });
		res.end(
			JSON.stringify({
				MessageId: randomUUID(),
				MD5OfMessageBody: createHash("md5")
					.update(input.MessageBody)
					.digest("hex"),
			}),
		);
		return;
	}
	if (
		req.method === "PUT" &&
		host.endsWith(`.amazonaws.com`) &&
		host.includes(".s3.")
	) {
		seen.puts.push({
			host,
			url: req.url,
			headers: req.headers,
			body,
			signed: isSigned(req),
		});
		res.writeHead(200, {
			etag: `"${createHash("md5").update(body).digest("hex")}"`,
		});
		res.end();
		return;
	}
	seen.other.push({ host, method: req.method, target });
	res.writeHead(400, { "content-type": "application/json" });
	res.end('{"__type":"SmokeUnexpectedRequest"}');
});
await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
const { port } = server.address();

const reroute = (options, callback) => {
	const host = options?.hostname ?? options?.host;
	if (typeof host !== "string" || !host.endsWith(".amazonaws.com")) {
		throw blockedError(host);
	}
	const { agent: _agent, protocol: _protocol, ...rest } = options;
	return http.request(
		{
			...rest,
			protocol: "http:",
			host: "127.0.0.1",
			hostname: "127.0.0.1",
			port,
			headers: { ...rest.headers, "x-smoke-original-host": host },
		},
		callback,
	);
};
https.request = (options, callback) => {
	if (typeof options === "string" || options instanceof URL) {
		throw blockedError(String(options));
	}
	return reroute(options, callback);
};
https.get = (options) => {
	throw blockedError(options?.host ?? String(options));
};
syncBuiltinESMExports();

// ── 3. Lambda-like environment with dummy credentials ───────────────────────
for (const name of Object.keys(process.env)) {
	if (name.startsWith("AWS_")) delete process.env[name];
}
const missing = join(tmpdir(), `sb12-ingress-smoke-${process.pid}-absent`);
Object.assign(process.env, {
	AWS_ACCESS_KEY_ID: `smoke${randomBytes(8).toString("hex")}`,
	AWS_SECRET_ACCESS_KEY: randomBytes(20).toString("hex"),
	AWS_SESSION_TOKEN: randomBytes(16).toString("hex"),
	AWS_REGION: REGION,
	AWS_EC2_METADATA_DISABLED: "true",
	AWS_CONFIG_FILE: join(missing, "config"),
	AWS_SHARED_CREDENTIALS_FILE: join(missing, "credentials"),
	INGEST_RAW_BUCKET: BUCKET,
	INGEST_QUEUE_URL: QUEUE_URL,
	INGRESS_EDGE_KEYS_SECRET_ARN: SECRET_ID,
});

const lines = [];
const realLog = console.log;
console.log = (...values) => {
	lines.push(values.map(String).join(" "));
};

const failures = [];
const check = (condition, label) => {
	if (!condition) failures.push(label);
};

const { handler } = await import(pathToFileURL(bundlePath).href);
const context = { getRemainingTimeInMillis: () => 10_000 };
const event = (
	method,
	{
		path = "/webhooks/meta",
		query = "",
		headers = {},
		body,
		base64 = false,
	} = {},
) => ({
	version: "2.0",
	routeKey: `${method} ${path}`,
	rawPath: path,
	rawQueryString: query,
	headers: { "content-type": "application/json", ...headers },
	requestContext: { http: { method, path } },
	body,
	isBase64Encoded: base64,
});
const sign = (bytes, secret) =>
	`sha256=${createHmac("sha256", secret).update(bytes).digest("hex")}`;

// ── 4. Scenario ─────────────────────────────────────────────────────────────
const phoneNumberId = `1${randomBytes(7).readUIntBE(0, 6).toString().padStart(14, "0").slice(0, 14)}`;
const workspaceId = randomUUID();
const body = JSON.stringify({
	object: "whatsapp_business_account",
	entry: [
		{
			id: "100000000000001",
			changes: [
				{
					field: "messages",
					value: {
						messaging_product: "whatsapp",
						metadata: {
							display_phone_number: "15550100",
							phone_number_id: phoneNumberId,
						},
						messages: [
							{
								from: "15550142",
								id: `wamid.${randomUUID()}`,
								timestamp: "1763460000",
								type: "text",
								text: { body: "smoke" },
							},
						],
					},
				},
			],
		},
	],
});
const signature = sign(body, keySet.keys[1].appSecret);
const sha256 = createHash("sha256").update(body).digest("hex");

const coldStart = performance.now();
const first = await handler(
	event("POST", {
		query: `w=${workspaceId}`,
		headers: { "x-hub-signature-256": signature },
		body,
	}),
	context,
);
const coldMs = performance.now() - coldStart;
check(
	first.statusCode === 200 && first.body === '{"ok":true}',
	"signed POST answers 200",
);
check(
	seen.secrets.length === 1 && seen.secrets[0].signed,
	"one signed GetSecretValue",
);
check(
	seen.secrets[0]?.input.SecretId === SECRET_ID,
	"GetSecretValue uses INGRESS_EDGE_KEYS_SECRET_ARN",
);

const put = seen.puts[0];
// SDK v3 appends `?x-id=PutObject`; virtual-hosted or path-style bucket.
const putPath = put ? put.url.split("?")[0] : "";
const putKey = put
	? put.host.startsWith(`${BUCKET}.`)
		? putPath.slice(1)
		: putPath.slice(BUCKET.length + 2)
	: "";
check(Boolean(put?.signed), "signed PutObject");
check(
	new RegExp(`^webhook-raw/\\d{4}/\\d{2}/\\d{2}/${sha256}\\.json$`).test(
		putKey,
	),
	"PutObject key is the hash-derived raw key",
);
check(
	put?.body.equals(Buffer.from(body)) === true,
	"PutObject carries the exact bytes",
);
check(
	put?.headers["x-amz-checksum-sha256"] ===
		Buffer.from(sha256, "hex").toString("base64"),
	"PutObject sends ChecksumSHA256",
);
check(put?.headers["x-amz-meta-source"] === "meta", "metadata source");
check(
	put?.headers["x-amz-meta-edge-key"] === keySet.keys[1].id,
	"metadata edge-key",
);
check(put?.headers["x-amz-meta-w"] === workspaceId, "metadata w hint");
check(
	put?.headers["x-amz-meta-hub-signature-256"] === signature,
	"metadata signature",
);

const send = seen.sends[0];
const message = send ? JSON.parse(send.input.MessageBody) : {};
check(Boolean(send?.signed), "signed SendMessage");
check(send?.input.QueueUrl === QUEUE_URL, "SendMessage to INGEST_QUEUE_URL");
check(
	message.s3Key === putKey && message.sha256 === sha256,
	"ingest message points at the object",
);
check(message.phoneNumberId === phoneNumberId, "ingest message phoneNumberId");
check(
	typeof message.receivedAt === "string" &&
		!Number.isNaN(Date.parse(message.receivedAt)),
	"ingest message receivedAt",
);

const forged = await handler(
	event("POST", {
		headers: {
			"x-hub-signature-256": sign(body, randomBytes(24).toString("hex")),
		},
		body,
	}),
	context,
);
check(forged.statusCode === 401, "forged signature answers 401");
check(
	seen.puts.length === 1 && seen.sends.length === 1,
	"forged signature stores nothing",
);

const base64 = await handler(
	event("POST", {
		path: "/webhooks/whatsapp",
		headers: { "x-hub-signature-256": sign(body, keySet.keys[0].appSecret) },
		body: Buffer.from(body).toString("base64"),
		base64: true,
	}),
	context,
);
check(
	base64.statusCode === 200 &&
		seen.puts[1]?.headers["x-amz-meta-source"] === "whatsapp",
	"base64 POST on /webhooks/whatsapp answers 200",
);

const challenge = await handler(
	event("GET", {
		query: new URLSearchParams({
			"hub.mode": "subscribe",
			"hub.verify_token": keySet.keys[0].verifyToken,
			"hub.challenge": "1158201444",
		}).toString(),
	}),
	context,
);
check(
	challenge.statusCode === 200 && challenge.body === "1158201444",
	"GET challenge answers 200",
);
check(
	challenge.headers["x-content-type-options"] === "nosniff",
	"GET challenge is nosniff",
);
const badChallenge = await handler(
	event("GET", {
		query: "hub.mode=subscribe&hub.verify_token=x&hub.challenge=%3Cscript%3E",
	}),
	context,
);
check(badChallenge.statusCode === 400, "bad challenge answers 400");
const notFound = await handler(event("POST", { path: "/nope", body }), context);
check(notFound.statusCode === 404, "unknown route answers 404");

const warm = [];
for (let index = 0; index < 200; index += 1) {
	const started = performance.now();
	const response = await handler(
		event("POST", { headers: { "x-hub-signature-256": signature }, body }),
		context,
	);
	warm.push(performance.now() - started);
	if (response.statusCode !== 200)
		failures.push(`warm request ${index} answered ${response.statusCode}`);
}
warm.sort((a, b) => a - b);
const pct = (p) =>
	warm[Math.min(warm.length - 1, Math.ceil((p / 100) * warm.length) - 1)];

check(seen.secrets.length === 1, "the key set was fetched once");
check(seen.other.length === 0, "no unexpected AWS request");
check(blocked.length === 0, "nothing tried to leave the host");
const secrets = keySet.keys.flatMap((key) => [key.appSecret, key.verifyToken]);
for (const line of lines) {
	let parsed = null;
	try {
		parsed = JSON.parse(line);
	} catch {
		failures.push("a log line is not JSON");
	}
	check(
		typeof parsed?.event === "string" && parsed.event.startsWith("ingress."),
		"log lines carry an ingress.* event",
	);
	check(
		![body, signature, workspaceId, phoneNumberId, ...secrets].some((value) =>
			line.includes(value),
		),
		"log lines carry no sensitive value",
	);
}
check(lines.length === 206, `one log line per request (${lines.length})`);

console.log = realLog;
server.closeAllConnections();
server.close();
if (failures.length > 0) {
	console.error(`smoke FAILED:\n- ${[...new Set(failures)].join("\n- ")}`);
	if (blocked.length > 0)
		console.error(`blocked egress attempts: ${blocked.join(", ")}`);
	process.exit(1);
}
console.log(
	`smoke ok: bundled SDK + loopback fakes; cold first request ${coldMs.toFixed(1)} ms, warm accepted p50 ${pct(50).toFixed(2)} ms p99 ${pct(99).toFixed(2)} ms (n=${warm.length}); egress attempts blocked: ${blocked.length}`,
);
process.exit(0);
