/**
 * BORD-1108 (DATA P3): DB_BACKEND flag and bridge config parsing. Every
 * misconfiguration throws (fail closed: never fall back to Supabase), and no
 * error message echoes a secret or a configured value.
 */
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import {
	DbBackendConfigError,
	resolveBridgeConfig,
	resolveBridgeJwtConfig,
	resolveDbBackend,
} from "./config";

const SECRET = "unit-test-bridge-hmac-key-not-used-anywhere-else";

const bridgeEnv = (overrides: Record<string, string | undefined> = {}) => ({
	DB_BACKEND: "bridge",
	BRIDGE_URL: "https://abc123.execute-api.eu-south-1.amazonaws.com/sb12",
	BRIDGE_JWT_SECRET: SECRET,
	...overrides,
});

const thrown = (fn: () => unknown): Error => {
	try {
		fn();
	} catch (error) {
		return error as Error;
	}
	throw new Error("expected a throw");
};

describe("resolveDbBackend", () => {
	it.each([
		[{}, "supabase"],
		[{ DB_BACKEND: "" }, "supabase"],
		[{ DB_BACKEND: "supabase" }, "supabase"],
		[{ DB_BACKEND: "  supabase " }, "supabase"],
		[{ DB_BACKEND: "bridge" }, "bridge"],
	])("%j -> %s", (env, expected) => {
		expect(resolveDbBackend(env)).toBe(expected);
	});

	it.each([
		"Bridge",
		"SUPABASE",
		"aurora",
		"postgres",
		"true",
		"1",
		"bridge,supabase",
	])("throws on %j without echoing the value", (value) => {
		const error = thrown(() => resolveDbBackend({ DB_BACKEND: value }));
		expect(error).toBeInstanceOf(DbBackendConfigError);
		expect(error.message).toContain("DB_BACKEND");
		expect(error.message).not.toContain(value);
	});

	it("reads process.env by default", () => {
		const previous = process.env.DB_BACKEND;
		try {
			delete process.env.DB_BACKEND;
			expect(resolveDbBackend()).toBe("supabase");
			process.env.DB_BACKEND = "bridge";
			expect(resolveDbBackend()).toBe("bridge");
		} finally {
			if (previous === undefined) delete process.env.DB_BACKEND;
			else process.env.DB_BACKEND = previous;
		}
	});
});

describe("resolveBridgeConfig: BRIDGE_URL", () => {
	it.each([
		[
			"https://abc123.execute-api.eu-south-1.amazonaws.com/sb12",
			"https://abc123.execute-api.eu-south-1.amazonaws.com/sb12/rest/v1/",
		],
		[
			"https://abc123.execute-api.eu-south-1.amazonaws.com/sb12/",
			"https://abc123.execute-api.eu-south-1.amazonaws.com/sb12/rest/v1/",
		],
		[
			"https://abc123.execute-api.eu-south-1.amazonaws.com/sb12//",
			"https://abc123.execute-api.eu-south-1.amazonaws.com/sb12/rest/v1/",
		],
		[
			"  HTTPS://ABC123.execute-api.eu-south-1.amazonaws.com:443/sb12 ",
			"https://abc123.execute-api.eu-south-1.amazonaws.com/sb12/rest/v1/",
		],
		[
			"http://postgrest.sb12.internal:8080",
			"http://postgrest.sb12.internal:8080/rest/v1/",
		],
		[
			"http://postgrest.sb12.internal:8080/",
			"http://postgrest.sb12.internal:8080/rest/v1/",
		],
		[
			"http://sb12-postgrest.sb12-vpc.internal:8080",
			"http://sb12-postgrest.sb12-vpc.internal:8080/rest/v1/",
		],
		["http://localhost:3000", "http://localhost:3000/rest/v1/"],
		["http://127.0.0.1:55533/base/", "http://127.0.0.1:55533/base/rest/v1/"],
		["http://[::1]:8080", "http://[::1]:8080/rest/v1/"],
		["https://bridge.example.com", "https://bridge.example.com/rest/v1/"],
	])("%s -> %s", (url, restPrefix) => {
		const config = resolveBridgeConfig(bridgeEnv({ BRIDGE_URL: url }));
		expect(config.restPrefix).toBe(restPrefix);
		expect(config.baseUrl).toBe(restPrefix.slice(0, -"/rest/v1/".length));
	});

	it.each([
		[undefined, "missing"],
		["", "empty"],
		["   ", "blank"],
		["/sb12", "relative"],
		["bridge.example.com", "no scheme"],
		["ftp://bridge.example.com", "not http(s)"],
		["http://bridge.example.com", "plain http to a public host"],
		["http://10.0.0.12:8080", "plain http to a private IP"],
		["http://internal:8080", "plain http to a bare 'internal' host"],
		["http://postgrest.internal.example.com", "'.internal' not at the end"],
		["https://bridge.example.com/sb12?debug=1", "query string"],
		["https://bridge.example.com/sb12#x", "fragment"],
		["https://bridge.example.com/sb12/rest/v1", "already ends in /rest/v1"],
		["https://bridge.example.com/sb12/rest/v1/", "already ends in /rest/v1/"],
		["http://.internal", "empty label before .internal"],
		["http://a..internal", "empty label inside an .internal host"],
		["http://sb12..sb12-vpc.internal:8080", "empty label, with a port"],
		["https://bridge..example.com/sb12", "empty label (https)"],
		["https://.example.com", "leading empty label (https)"],
		["https://bridge.example.com./sb12", "trailing dot: empty root label"],
	])("rejects %j (%s)", (url) => {
		const error = thrown(() =>
			resolveBridgeConfig(bridgeEnv({ BRIDGE_URL: url })),
		);
		expect(error).toBeInstanceOf(DbBackendConfigError);
		expect(error.message).toContain("BRIDGE_URL");
		if (url?.trim()) expect(error.message).not.toContain(url.trim());
	});

	it("rejects credentials in the URL without echoing them", () => {
		const error = thrown(() =>
			resolveBridgeConfig(
				bridgeEnv({ BRIDGE_URL: "https://ops:hunter2-pw@bridge.example.com" }),
			),
		);
		expect(error).toBeInstanceOf(DbBackendConfigError);
		expect(error.message).not.toContain("hunter2-pw");
		expect(error.message).not.toContain("ops:");
	});
});

describe("resolveBridgeConfig: secret, TTL, timing", () => {
	it.each([
		[undefined, "missing"],
		["", "empty"],
		["x".repeat(31), "31 characters"],
	])("rejects BRIDGE_JWT_SECRET %s (%s) without echoing it", (secret) => {
		const error = thrown(() =>
			resolveBridgeConfig(bridgeEnv({ BRIDGE_JWT_SECRET: secret })),
		);
		expect(error).toBeInstanceOf(DbBackendConfigError);
		expect(error.message).toContain("BRIDGE_JWT_SECRET");
		if (secret) expect(error.message).not.toContain(secret);
	});

	it("accepts a 32-character secret and keeps it byte-exact (no trim)", () => {
		const secret = `  ${"k".repeat(30)}`;
		expect(secret).toHaveLength(32);
		expect(resolveBridgeJwtConfig({ BRIDGE_JWT_SECRET: secret }).secret).toBe(
			secret,
		);
	});

	it.each([
		[undefined, 300],
		["", 300],
		["300", 300],
		["120", 120],
		["60", 60],
		["59", 60],
		["0", 60],
		["-5", 60],
		["900", 900],
		["901", 900],
		["86400", 900],
		[" 450 ", 450],
	])("BRIDGE_JWT_TTL_SECONDS %j -> %i", (ttl, expected) => {
		expect(
			resolveBridgeJwtConfig({
				BRIDGE_JWT_SECRET: SECRET,
				BRIDGE_JWT_TTL_SECONDS: ttl,
			}).ttlSeconds,
		).toBe(expected);
	});

	it.each([
		"abc",
		"1.5",
		"5m",
		"1e3",
	])("rejects BRIDGE_JWT_TTL_SECONDS %j", (ttl) => {
		const error = thrown(() =>
			resolveBridgeJwtConfig({
				BRIDGE_JWT_SECRET: SECRET,
				BRIDGE_JWT_TTL_SECONDS: ttl,
			}),
		);
		expect(error).toBeInstanceOf(DbBackendConfigError);
		expect(error.message).toContain("BRIDGE_JWT_TTL_SECONDS");
	});

	it.each([
		[undefined, false],
		["", false],
		["off", false],
		["1", false],
		["log", true],
		[" log ", true],
	])("DB_BRIDGE_TIMING %j -> %s", (timing, expected) => {
		expect(
			resolveBridgeConfig(bridgeEnv({ DB_BRIDGE_TIMING: timing })).timing,
		).toBe(expected);
	});

	it("the resolved config never carries the secret into its string forms", () => {
		const config = resolveBridgeConfig(bridgeEnv());
		expect(config.secret).toBe(SECRET);
		expect(String(config)).not.toContain(SECRET);
		expect(JSON.stringify(config)).not.toContain(SECRET);
		expect(inspect(config, { depth: 5 })).not.toContain(SECRET);
		expect(Object.keys(config)).not.toContain("secret");
	});
});
