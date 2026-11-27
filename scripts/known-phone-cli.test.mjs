import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import test from "node:test";
import { makeGraphGet, parseTargetArgs } from "./lib/known-phone-cli.mjs";
import { checkKnownPhone } from "./lib/known-phone-discovery.mjs";

const target = {
	wabaId: "120",
	phoneId: "340",
	expectedNumber: "+39 0123 4567",
};
const opts = [
	"--waba",
	"120",
	"--phone-id",
	"340",
	"--number",
	"+39 0123 4567",
];
const token = "test_opaque_value";
const version = "v99.0";
const params = { fields: "id,display_phone_number" };
const cli = new URL("./whatsapp-check.mjs", import.meta.url).pathname;
const preload = new URL(
	"./test-fixtures/known-phone-cli-preload.mjs",
	import.meta.url,
).pathname;
const proofFlag = "--app-secret-proof";

function runFixture(flags, pages, { secret = "fixture-key", env = {} } = {}) {
	const proof = flags.includes(proofFlag)
		? createHmac("sha256", secret).update(token).digest("hex")
		: undefined;
	const p = spawnSync(
		process.execPath,
		["--import", preload, cli, ...flags, ...opts],
		{
			encoding: "utf8",
			timeout: 5_000,
			stdio: ["pipe", "pipe", "pipe", "pipe"],
			input: JSON.stringify({ pages, token, secret, proof }),
			env: { WHATSAPP_META_API_VERSION: version, ...env },
		},
	);
	assert.ifError(p.error);
	for (const sensitive of [token, secret, proof, "private fixture"].filter(
		Boolean,
	)) {
		assert.ok(
			!`${p.stdout}${p.stderr}${p.output[3]}`.includes(sensitive),
			"private output",
		);
	}
	return { ...p, trace: p.output[3].trim().split("\n").filter(Boolean) };
}

test("proof flag is valueless and dry plan still needs neither prompt nor transport", () => {
	const p = runFixture([proofFlag, "--plan"], []);
	assert.equal(p.status, 0);
	assert.match(p.stdout, /no credentials needed/);
	assert.deepEqual(p.trace, []);
	for (const extra of [
		[proofFlag, "fixture-value"],
		[proofFlag, proofFlag],
		["--app-secret", "fixture-value"],
		["--appsecret_proof=x"],
	]) {
		assert.throws(() => parseTargetArgs([...opts, ...extra]));
	}
});

const base = `https://graph.facebook.com/${version}/`;
const edgeUrl = `${base}120/phone_numbers?fields=id%2Cdisplay_phone_number`;
const nodeUrl = `${base}340?fields=id%2Cdisplay_phone_number`;
const row = { id: target.phoneId, display_phone_number: target.expectedNumber };
const page = (url, body, status = 200) => ({
	url,
	text: JSON.stringify(body),
	status,
});

test("public proof run signs every rebuilt page and never exposes a credential or URL in argv", () => {
	const after = 'A&appsecret_proof=ignored#"\\';
	const p = runFixture(
		[proofFlag],
		[
			page(edgeUrl, {
				data: [],
				paging: { next: "https://unused.invalid/other", cursors: { after } },
			}),
			page(`${edgeUrl}&${new URLSearchParams({ after })}`, { data: [row] }),
		],
	);
	assert.equal(p.status, 0);
	assert.deepEqual(p.trace, [
		"prompt:token",
		"prompt:secret",
		"pinned GET",
		"pinned GET",
	]);
	assert.deepEqual(JSON.parse(p.stdout), { status: "match" });
});

test("public bearer-only run reports required proof without prompting again or probing", () => {
	const p = runFixture(
		[],
		[
			page(
				edgeUrl,
				{
					error: {
						code: 100,
						message:
							"API calls from the server require an appsecret_proof argument. private fixture",
					},
				},
				400,
			),
		],
	);
	assert.equal(p.status, 1);
	assert.deepEqual(p.trace, ["prompt:token", "pinned GET"]);
	assert.deepEqual(JSON.parse(p.stdout), {
		status: "appsecret_proof_required",
		diagnostics: { httpStatus: 400, metaCode: 100 },
	});
});

test("generic code 100 permits a signed phone probe, never a membership match", () => {
	const p = runFixture(
		[proofFlag],
		[page(edgeUrl, { error: { code: 100 } }, 400), page(nodeUrl, row)],
	);
	assert.equal(p.status, 1);
	assert.deepEqual(p.trace, [
		"prompt:token",
		"prompt:secret",
		"pinned GET",
		"pinned GET",
	]);
	assert.equal(JSON.parse(p.stdout).phoneProbe, "readable_phone_only");
});

test("proof rejection and noisy curl failure never print upstream text, signed URL or stderr", () => {
	const error = {
		code: 100,
		message:
			"Invalid appsecret_proof provided in the API argument. private fixture",
	};
	for (const [response, result] of [
		[
			page(edgeUrl, { error }, 400),
			{
				status: "appsecret_proof_invalid",
				diagnostics: { httpStatus: 400, metaCode: 100 },
			},
		],
		[{ url: edgeUrl, noisyFailure: true }, { status: "request_failed" }],
	]) {
		const p = runFixture([proofFlag], [response]);
		assert.equal(p.status, 1);
		assert.deepEqual(p.trace, ["prompt:token", "prompt:secret", "pinned GET"]);
		assert.deepEqual(JSON.parse(p.stdout), result);
	}
});

test("blank or control characters in the hidden secret stop before transport", () => {
	for (const secret of [
		"",
		"bad\rvalue",
		"bad\u0000value",
		"bad\n",
		"bad\tvalue",
	]) {
		const p = runFixture([proofFlag], [], { secret });
		assert.equal(p.status, 2);
		assert.deepEqual(p.trace, ["prompt:token", "prompt:secret"]);
	}
});

test("refuses child-process debug logging before credential entry", () => {
	const p = runFixture([proofFlag], [], {
		env: { NODE_DEBUG: "child_process" },
	});
	assert.equal(p.status, 2);
	assert.deepEqual(p.trace, []);
});

test("public dry plan takes no credentials, never starts Graph, and names gate for writes", () => {
	const p = spawnSync(process.execPath, [cli, "--plan", ...opts], {
		encoding: "utf8",
		input: "",
		timeout: 5_000,
	});
	assert.equal(p.status, 0, p.stderr);
	assert.match(p.stdout, /120\/phone_numbers/);
	assert.match(p.stdout, /340/);
	assert.match(p.stdout, /no requests/i);
	assert.match(p.stdout, /register/i);
});
test("no token, pin, extra switches, duplicate switches or invalid IDs accepted from argv", () => {
	for (const extra of [
		["--pin", "000000"],
		["--token", token],
		["--apply"],
		["--waba", "9"],
	])
		assert.throws(() => parseTargetArgs([...opts, ...extra]));
	assert.throws(() => parseTargetArgs(["--waba", "../12", ...opts.slice(2)]));
	assert.deepEqual(parseTargetArgs(opts).target, target);
});
test("transport pins origin, path, query and method; config goes over stdin only", async () => {
	let invoked = 0;
	const fake = (bin, args, options) => {
		invoked++;
		assert.equal(bin, "curl");
		assert.equal(args[0], "-q");
		assert.ok(args.includes("-K"));
		assert.equal(args[args.indexOf("-K") + 1], "-");
		assert.ok(!args.includes("-L") && !args.includes("--location"));
		assert.equal(args[args.indexOf("--request") + 1], "GET");
		assert.doesNotMatch(JSON.stringify(args), /test_opaque_value/);
		assert.doesNotMatch(
			JSON.stringify(options.env),
			/test_opaque_value|SSLKEYLOGFILE|HTTP_PROXY/,
		);
		assert.ok(!args.some((arg) => arg.includes("https://")));
		assert.ok(
			options.input
				.split("\n")
				.includes(`header = "Authorization: Bearer ${token}"`),
		);
		const u = new URL(/^url = "([^"]+)"$/m.exec(options.input)[1]);
		assert.equal(u.origin, "https://graph.facebook.com");
		assert.equal(u.pathname, "/v99.0/120/phone_numbers");
		assert.equal(u.searchParams.get("after"), "x&access_token=evil");
		return '{"data":[]}\n200';
	};
	assert.deepEqual(
		await makeGraphGet(target, token, version, { invoke: fake })(
			"120/phone_numbers",
			{ ...params, after: "x&access_token=evil" },
		),
		{ body: { data: [] }, status: 200 },
	);
	assert.equal(invoked, 1);
});
test("rejects credentials containing config delimiters, malformed version, other assets and extra query parameters before invoking curl", async () => {
	const never = () => assert.fail("unexpected request");
	for (const secret of ["bad\nvalue", 'x"abc', "bad\\x", ""])
		assert.throws(() =>
			makeGraphGet(target, secret, version, { invoke: never }),
		);
	assert.throws(() => makeGraphGet(target, token, "//evil", { invoke: never }));
	const get = makeGraphGet(target, token, version, { invoke: never });
	for (const [path, p] of [
		["121/phone_numbers", params],
		["340/register", params],
		["https://example.com", params],
		["120/phone_numbers", { ...params, access_token: "x" }],
		["120/phone_numbers", { ...params, appsecret_proof: "other" }],
		["120/phone_numbers", { ...params, after: "end\r\n" }],
		["340", { ...params, after: "A" }],
		["340", { fields: "id,other" }],
	])
		await assert.rejects(() => get(path, p), /request refused/);
});
// Use real execFileSync errors, not a TimeoutError injected into the engine.
// The stand-in exits like curl, or stalls until Node kills it. No sockets.
for (const [name, program, timeout, expected] of [
	[
		"curl exit 28",
		"process.stderr.write('private fixture'); process.exit(28)",
		2_000,
		"retry",
	],
	["ETIMEDOUT", "setInterval(() => {}, 1000)", 100, "retry"],
	[
		"ordinary curl failure",
		"process.stderr.write('private fixture'); process.exit(7)",
		2_000,
		"request_failed",
	],
]) {
	test(name, { timeout: 5_000 }, async () => {
		let calls = 0;
		const get = makeGraphGet(target, token, version, {
			invoke: (_bin, _args, options) => {
				calls++;
				return execFileSync(process.execPath, ["-e", program], {
					...options,
					timeout,
				});
			},
		});
		assert.deepEqual(await checkKnownPhone(target, get), { status: expected });
		assert.equal(calls, 1);
	});
}
test("a malformed provider body or a curl error never echoes it or its stderr", async () => {
	for (const reply of [
		() => "<token-and-PII>\n200",
		() => {
			throw new Error("token-and-PII");
		},
	]) {
		const get = makeGraphGet(target, token, version, { invoke: reply });
		await assert.rejects(
			() => get("340", params),
			(e) => !String(e).includes("token-and-PII"),
		);
	}
});
