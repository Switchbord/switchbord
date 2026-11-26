import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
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
		assert.equal(options.input, `header = "Authorization: Bearer ${token}"\n`);
		const u = new URL(args.at(-1));
		assert.equal(u.origin, "https://graph.facebook.com");
		assert.equal(u.pathname, "/v99.0/120/phone_numbers");
		assert.equal(u.searchParams.get("after"), "x&access_token=evil");
		return '{"data":[]}\n200';
	};
	assert.deepEqual(
		await makeGraphGet(
			target,
			token,
			version,
			fake,
		)("120/phone_numbers", { ...params, after: "x&access_token=evil" }),
		{ body: { data: [] }, status: 200 },
	);
	assert.equal(invoked, 1);
});
test("rejects credentials containing config delimiters, malformed version, other assets and extra query parameters before invoking curl", async () => {
	const never = () => assert.fail("unexpected request");
	for (const secret of ["bad\nvalue", 'x"abc', "bad\\x", ""])
		assert.throws(() => makeGraphGet(target, secret, version, never));
	assert.throws(() => makeGraphGet(target, token, "//evil", never));
	const get = makeGraphGet(target, token, version, never);
	for (const [path, p] of [
		["121/phone_numbers", params],
		["340/register", params],
		["https://example.com", params],
		["120/phone_numbers", { ...params, access_token: "x" }],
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
		const get = makeGraphGet(target, token, version, (_bin, _args, options) => {
			calls++;
			return execFileSync(process.execPath, ["-e", program], {
				...options,
				timeout,
			});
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
		const get = makeGraphGet(target, token, version, reply);
		await assert.rejects(
			() => get("340", params),
			(e) => !String(e).includes("token-and-PII"),
		);
	}
});
