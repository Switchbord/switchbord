import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Redirect only the dial, not request/response streams or observers. Even a
// broken production origin check must not let a test leave loopback.
export const target = {
	origin: "",
	ca: undefined as Buffer | undefined,
	servername: "fixture.invalid",
	attempts: 0,
};
type H2 = typeof import("node:http2");
export function loopbackH2(h2: H2) {
	const connect: H2["connect"] = (
		authority,
		options,
		listener?: Parameters<H2["connect"]>[2],
	) => {
		target.attempts++;
		if (
			String(authority) !== "https://graph.facebook.com" ||
			!/^https:\/\/127\.0\.0\.1:\d+$/.test(target.origin)
		)
			throw new Error("unexpected discovery authority");
		return h2.connect(
			target.origin,
			{ ...options, servername: target.servername, ca: target.ca },
			typeof options === "function" ? options : listener,
		);
	};
	return { ...h2, connect, default: { ...h2, connect } };
}

// Test-only TLS identity. No stored keys, shared trust changes or production
// binary dependency. openssl writes the disposable private key into a 0700 dir.
export function loopbackIdentity() {
	const dir = mkdtempSync(join(tmpdir(), "discovery-tls-"));
	const key = join(dir, "key");
	try {
		const cert = execFileSync(
			"openssl",
			[
				"req",
				"-x509",
				"-newkey",
				"ec",
				"-pkeyopt",
				"ec_paramgen_curve:P-256",
				"-nodes",
				"-keyout",
				key,
				"-days",
				"1",
				"-subj",
				"/CN=fixture.invalid",
				"-addext",
				"subjectAltName=DNS:fixture.invalid",
			],
			{ stdio: ["ignore", "pipe", "pipe"] },
		);
		return { key: readFileSync(key), cert };
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
