import { execFileSync } from "node:child_process";
import { validKnownPhoneInput } from "../../packages/whatsapp/known-phone.mjs";

const keys = new Map([
	["--waba", "wabaId"],
	["--phone-id", "phoneId"],
	["--number", "expectedNumber"],
]);
export function parseTargetArgs(argv) {
	const target = {},
		flags = new Set();
	for (let i = 0; i < argv.length; i++) {
		const flag = argv[i];
		if (flags.has(flag)) throw new Error("invalid arguments");
		flags.add(flag);
		if (flag === "--plan") continue;
		if (!keys.has(flag)) throw new Error("invalid arguments");
		target[keys.get(flag)] = argv[++i];
	}
	if (!validKnownPhoneInput(target)) throw new Error("invalid arguments");
	return { target, plan: flags.has("--plan") };
}
// Do not inherit curlrc, proxy, SSL key log, TLS overrides, or debug variables.
const toolEnv = { PATH: "/usr/bin:/bin:/usr/local/bin", LANG: "C" };
export function readHiddenToken() {
	if (!process.stdin.isTTY || !process.stderr.isTTY)
		throw new Error("interactive terminal required");
	try {
		// Python's getpass restores terminal echo on interrupts. Never let it fall back to an echoed read.
		return execFileSync(
			"python3",
			[
				"-I",
				"-c",
				"import getpass,sys,warnings; warnings.simplefilter('error',getpass.GetPassWarning); sys.stdout.write(getpass.getpass('Fresh system-user token (hidden): '))",
			],
			{
				env: toolEnv,
				encoding: "utf8",
				stdio: ["inherit", "pipe", "inherit"],
				maxBuffer: 8192,
			},
		);
	} catch {
		throw new Error("token input unavailable");
	}
}
export function makeGraphGet(target, token, version, invoke = execFileSync) {
	if (
		!validKnownPhoneInput(target) ||
		typeof token !== "string" ||
		!/^[A-Za-z0-9._~+/=-]{1,8192}$/.test(token) ||
		!/^v[0-9]{1,3}\.[0-9]{1,2}$/.test(version)
	)
		throw new Error("invalid token format or version");
	const deadline = performance.now() + 20000;
	return async (path, params) => {
		const edge = path === `${target.wabaId}/phone_numbers`;
		if (
			(!edge && path !== target.phoneId) ||
			!params ||
			params.fields !== "id,display_phone_number" ||
			Object.keys(params).some(
				(k) => k !== "fields" && !(edge && k === "after"),
			) ||
			("after" in params &&
				(typeof params.after !== "string" ||
					!/^[!-~]{1,2048}$/.test(params.after)))
		)
			throw new Error("request refused");
		const budget = Math.min(8000, Math.floor(deadline - performance.now()));
		if (budget < 1) throw new DOMException("deadline", "TimeoutError");
		const url = new URL(`https://graph.facebook.com/${version}/${path}`);
		url.search = new URLSearchParams(params).toString();
		let raw;
		try {
			raw = invoke(
				"curl",
				[
					"-q",
					"--silent",
					"--proto",
					"=https",
					"--max-redirs",
					"0",
					"--max-time",
					String(budget / 1000),
					"--max-filesize",
					"524288",
					"--request",
					"GET",
					"-K",
					"-",
					"--write-out",
					"\n%{http_code}",
					"--url",
					url.href,
				],
				{
					env: toolEnv,
					input: `header = "Authorization: Bearer ${token}"\n`,
					encoding: "utf8",
					timeout: budget + 150,
					killSignal: "SIGKILL",
					maxBuffer: 525312,
					stdio: ["pipe", "pipe", "pipe"],
				},
			);
		} catch (error) {
			// Never forward child stderr, stdout, argv, or the original error.
			if (error?.status === 28 || error?.code === "ETIMEDOUT")
				throw new DOMException("deadline", "TimeoutError");
			throw new Error("transport unavailable");
		}
		const m = /\n([1-5][0-9]{2})$/.exec(raw);
		if (!m) throw new Error("invalid response");
		const status = Number(m[1]);
		try {
			return { status, body: JSON.parse(raw.slice(0, m.index)) };
		} catch {
			if (status !== 200) return { status, body: null };
			throw new Error("invalid response");
		}
	};
}
