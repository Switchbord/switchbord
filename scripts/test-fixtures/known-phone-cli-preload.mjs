// Child-process fixture: exercise the public CLI without launching Python or curl.
import childProcess from "node:child_process";
import { readFileSync, writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const input = JSON.parse(readFileSync(0, "utf8"));
// The wizard parity test supplies just the pages and expects bearer-only URLs on fd 3.
const parity = Array.isArray(input);
const { pages, token, secret, proof } = parity
	? { pages: input, token: "fixture-token" }
	: input;
const record = (value) => writeSync(3, `${value}\n`);
const exec = childProcess.execFileSync;
Object.defineProperty(process.stdin, "isTTY", { value: true });
Object.defineProperty(process.stderr, "isTTY", { value: true });
childProcess.execFileSync = (file, args, options) => {
	if (
		!parity &&
		[token, secret, proof].some(
			(s) => s && JSON.stringify([args, options.env]).includes(s),
		)
	) {
		record("credential in argv or env");
	}
	if (file === "python3") {
		const wantsSecret = /issuing app/i.test(args.join(" "));
		if (!parity) record(wantsSecret ? "prompt:secret" : "prompt:token");
		return wantsSecret ? secret : token;
	}
	if (file !== "curl") throw new Error("unexpected executable");
	const page = pages.shift();
	if (!page) {
		record("unexpected extra request");
		throw new Error("no more fixtures");
	}
	const href = /^url = "([^"\\\r\n]+)"$/m.exec(options.input)?.[1];
	if (parity) {
		if (!href || new URL(href).searchParams.has("appsecret_proof"))
			throw new Error("expected bearer URL");
		record(href);
	} else {
		const expected = new URL(page.url);
		if (proof) expected.searchParams.set("appsecret_proof", proof);
		const lines = options.input.trimEnd().split("\n");
		const valid =
			lines.length === 2 &&
			lines.includes(`url = "${expected.href}"`) &&
			lines.includes(`header = "Authorization: Bearer ${token}"`);
		record(
			valid && !args.some((s) => /https:\/\/|appsecret_proof/.test(s))
				? "pinned GET"
				: "unexpected request",
		);
	}
	if (page.noisyFailure) {
		// A real child receives curl's argv and echoes its (synthetic) stdin on stderr.
		return exec(
			process.execPath,
			[
				"-e",
				"process.stdin.pipe(process.stderr); process.exitCode = 7",
				"--",
				...args,
			],
			options,
		);
	}
	return `${page.text}\n${page.status}`;
};
syncBuiltinESMExports();
