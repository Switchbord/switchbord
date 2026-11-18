#!/usr/bin/env node
/**
 * Fake-Meta sender for the R1 rehearsal (ADR Q §10 step 4; BORD-1110 AC "ACK
 * p99 < 300 ms"): signs synthetic WhatsApp deliveries with a test edge key and
 * POSTs them to the ingress URL, then prints latency percentiles and a status
 * histogram. Never prints the key or a signature.
 *
 *   node scripts/fake-meta-send.mjs --url <https://…/webhooks/meta> --key-file <0600 file>
 *        [--count 100] [--concurrency 4] [--rate <req/s>] [--workspace <uuid>] [--dry-run]
 *
 * --key-file holds only the test app secret (≥ 16 characters) and must not be
 * readable by group or others. --dry-run signs and self-checks the payloads
 * without any network call. Payloads are synthetic: fictional +1 555 01xx
 * numbers, random phone_number_ids and message ids. Production api/app hosts
 * are refused: this tool targets the API Gateway (execute-api) URL only.
 */
import {
	createHmac,
	randomInt,
	randomUUID,
	timingSafeEqual,
} from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { performance } from "node:perf_hooks";

const MAX_COUNT = 100_000;
const MAX_CONCURRENCY = 64;
const MIN_SECRET_LENGTH = 16;
const REFUSED_HOSTS = /(^|\.)switchbord\.ai$/i;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const fail = (message) => {
	console.error(`fake-meta-send: ${message}`);
	process.exit(1);
};

const parseArgs = (argv) => {
	const options = { count: 100, concurrency: 4, rate: 0, dryRun: false };
	for (let index = 0; index < argv.length; index += 1) {
		const flag = argv[index];
		const value = () => {
			const next = argv[index + 1];
			if (next === undefined) fail(`${flag} needs a value`);
			index += 1;
			return next;
		};
		if (flag === "--url") options.url = value();
		else if (flag === "--key-file") options.keyFile = value();
		else if (flag === "--count") options.count = Number(value());
		else if (flag === "--concurrency") options.concurrency = Number(value());
		else if (flag === "--rate") options.rate = Number(value());
		else if (flag === "--workspace") options.workspace = value();
		else if (flag === "--dry-run") options.dryRun = true;
		else fail(`unknown argument ${JSON.stringify(flag)}`);
	}
	if (!options.keyFile) fail("--key-file is required");
	if (
		!Number.isInteger(options.count) ||
		options.count < 1 ||
		options.count > MAX_COUNT
	) {
		fail(`--count must be 1-${MAX_COUNT}`);
	}
	if (
		!Number.isInteger(options.concurrency) ||
		options.concurrency < 1 ||
		options.concurrency > MAX_CONCURRENCY
	) {
		fail(`--concurrency must be 1-${MAX_CONCURRENCY}`);
	}
	if (!Number.isFinite(options.rate) || options.rate < 0)
		fail("--rate must be ≥ 0");
	if (options.workspace !== undefined && !UUID.test(options.workspace)) {
		fail("--workspace must be a UUID");
	}
	if (!options.dryRun) {
		if (!options.url) fail("--url is required (or use --dry-run)");
		let url;
		try {
			url = new URL(options.url);
		} catch {
			fail("--url is not a URL");
		}
		const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
		if (url.protocol !== "https:" && !local) fail("--url must be https");
		if (REFUSED_HOSTS.test(url.hostname)) {
			fail(
				"refusing a production Switchbord host; use the ingress execute-api URL",
			);
		}
		if (!/\/webhooks\/(meta|whatsapp)$/.test(url.pathname)) {
			fail("--url must end with /webhooks/meta or /webhooks/whatsapp");
		}
	}
	return options;
};

const readSecret = (path) => {
	let stats;
	try {
		stats = statSync(path);
	} catch {
		fail("--key-file cannot be read");
	}
	if (!stats.isFile()) fail("--key-file must be a regular file");
	if ((stats.mode & 0o077) !== 0)
		fail("--key-file must be mode 0600 (no group/other access)");
	const secret = readFileSync(path, "utf8").replace(/\r?\n$/, "");
	if (secret.length < MIN_SECRET_LENGTH || /[\r\n]/.test(secret)) {
		fail(
			`--key-file must hold one app secret of at least ${MIN_SECRET_LENGTH} characters`,
		);
	}
	return secret;
};

const digits = (length) =>
	Array.from({ length }, (_, index) =>
		String(randomInt(index === 0 ? 1 : 0, 10)),
	).join("");

/** One synthetic WhatsApp Cloud API delivery (fictional numbers, random ids). */
const syntheticDelivery = (phoneNumberId) =>
	JSON.stringify({
		object: "whatsapp_business_account",
		entry: [
			{
				id: digits(15),
				changes: [
					{
						field: "messages",
						value: {
							messaging_product: "whatsapp",
							metadata: {
								display_phone_number: "15550100",
								phone_number_id: phoneNumberId,
							},
							contacts: [
								{
									profile: { name: "R1 Load Test" },
									wa_id: `155501${randomInt(10, 100)}`,
								},
							],
							messages: [
								{
									from: `155501${randomInt(10, 100)}`,
									id: `wamid.${randomUUID()}`,
									timestamp: String(Math.floor(Date.now() / 1000)),
									type: "text",
									text: { body: `r1 load ${randomUUID()}` },
								},
							],
						},
					},
				],
			},
		],
	});

const sign = (body, secret) =>
	`sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;

const percentile = (sorted, p) =>
	sorted[
		Math.min(
			sorted.length - 1,
			Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
		)
	];

const main = async () => {
	const options = parseArgs(process.argv.slice(2));
	const secret = readSecret(options.keyFile);
	const phoneNumberId = digits(15);
	const deliveries = Array.from({ length: options.count }, () => {
		const body = syntheticDelivery(phoneNumberId);
		return { body, signature: sign(body, secret) };
	});

	if (options.dryRun) {
		const selfCheck = deliveries.every(({ body, signature }) =>
			timingSafeEqual(Buffer.from(signature), Buffer.from(sign(body, secret))),
		);
		if (!selfCheck) fail("self-check failed");
		console.log(
			`dry run: ${deliveries.length} synthetic deliveries signed and self-checked; nothing sent`,
		);
		return;
	}

	const url = new URL(options.url);
	if (options.workspace) url.searchParams.set("w", options.workspace);
	const latencies = [];
	const statuses = new Map();
	const startedAt = performance.now();
	let next = 0;
	const worker = async () => {
		while (next < deliveries.length) {
			const index = next;
			next += 1;
			if (options.rate > 0) {
				const due = startedAt + (index * 1000) / options.rate;
				const wait = due - performance.now();
				if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
			}
			const { body, signature } = deliveries[index];
			const sent = performance.now();
			let status = "network_error";
			try {
				const response = await fetch(url, {
					method: "POST",
					headers: {
						"content-type": "application/json",
						"x-hub-signature-256": signature,
					},
					body,
					signal: AbortSignal.timeout(15_000),
				});
				await response.arrayBuffer();
				status = String(response.status);
			} catch (error) {
				status = error instanceof Error ? error.name : "network_error";
			}
			latencies.push(performance.now() - sent);
			statuses.set(status, (statuses.get(status) ?? 0) + 1);
		}
	};
	await Promise.all(Array.from({ length: options.concurrency }, worker));
	const elapsed = (performance.now() - startedAt) / 1000;
	latencies.sort((a, b) => a - b);
	const ms = (value) => `${value.toFixed(1)} ms`;
	console.log(
		JSON.stringify({
			target: `${url.origin}${url.pathname}`,
			sent: deliveries.length,
			concurrency: options.concurrency,
			ratePerSecond: options.rate || null,
			elapsedSeconds: Number(elapsed.toFixed(2)),
			achievedRatePerSecond: Number((deliveries.length / elapsed).toFixed(1)),
			statuses: Object.fromEntries([...statuses].sort()),
			latency: {
				p50: ms(percentile(latencies, 50)),
				p95: ms(percentile(latencies, 95)),
				p99: ms(percentile(latencies, 99)),
				max: ms(latencies[latencies.length - 1]),
			},
		}),
	);
};

await main();
