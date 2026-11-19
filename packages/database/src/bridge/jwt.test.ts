/**
 * BORD-1108 (DATA P3): the bridge JWT. Signature and claims are verified
 * independently (node:crypto HMAC over the raw token parts), the cache is
 * exercised with fake timers.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DbBackendConfigError } from "./config";
import { BRIDGE_ROLES, clearBridgeJwtCache, mintBridgeJwt } from "./jwt";

const SECRET = "unit-test-bridge-hmac-key-not-used-anywhere-else";
const OTHER_SECRET = "another-unit-test-hmac-key-for-rotation-checks";
const USER = "22222222-2222-4222-8222-222222222222";
const OTHER_USER = "33333333-3333-4333-8333-333333333333";
const T0 = Date.UTC(2026, 10, 18, 12, 0, 0, 250);

const env = (overrides: Record<string, string | undefined> = {}) => ({
	BRIDGE_JWT_SECRET: SECRET,
	...overrides,
});

/** Independent HS256 verification: returns header + claims, throws on a bad signature. */
const verifyHs256 = (token: string, secret: string) => {
	const parts = token.split(".");
	expect(parts).toHaveLength(3);
	const [header, payload, signature] = parts;
	const expected = createHmac("sha256", secret)
		.update(`${header}.${payload}`)
		.digest();
	const actual = Buffer.from(signature, "base64url");
	if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
		throw new Error("bad signature");
	}
	for (const part of parts) expect(part).toMatch(/^[A-Za-z0-9_-]+$/);
	return {
		header: JSON.parse(Buffer.from(header, "base64url").toString("utf8")),
		claims: JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
	};
};

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(T0);
	clearBridgeJwtCache();
});

afterEach(() => {
	vi.useRealTimers();
	clearBridgeJwtCache();
});

describe("mintBridgeJwt: header, claims, signature", () => {
	it("service_role without sub", () => {
		const token = mintBridgeJwt({ role: "service_role" }, env());
		const { header, claims } = verifyHs256(token, SECRET);
		expect(header).toStrictEqual({ alg: "HS256", typ: "JWT" });
		const iat = Math.floor(T0 / 1000);
		expect(claims).toStrictEqual({
			iss: "sb12-app",
			aud: "sb12-bridge",
			role: "service_role",
			iat,
			exp: iat + 300,
		});
		expect(() => verifyHs256(token, OTHER_SECRET)).toThrow("bad signature");
	});

	it("authenticated with sub, custom TTL", () => {
		const token = mintBridgeJwt(
			{ role: "authenticated", sub: USER },
			env({ BRIDGE_JWT_TTL_SECONDS: "120" }),
		);
		const { claims } = verifyHs256(token, SECRET);
		const iat = Math.floor(T0 / 1000);
		expect(claims).toStrictEqual({
			iss: "sb12-app",
			aud: "sb12-bridge",
			role: "authenticated",
			sub: USER,
			iat,
			exp: iat + 120,
		});
	});

	it("anon and service_role may carry a sub", () => {
		for (const role of ["anon", "service_role"] as const) {
			const { claims } = verifyHs256(
				mintBridgeJwt({ role, sub: USER }, env()),
				SECRET,
			);
			expect(claims.role).toBe(role);
			expect(claims.sub).toBe(USER);
		}
	});

	it("TTL is clamped into the token (60..900)", () => {
		const short = verifyHs256(
			mintBridgeJwt(
				{ role: "service_role" },
				env({ BRIDGE_JWT_TTL_SECONDS: "5" }),
			),
			SECRET,
		).claims;
		expect(short.exp - short.iat).toBe(60);
		const long = verifyHs256(
			mintBridgeJwt(
				{ role: "service_role", sub: USER },
				env({ BRIDGE_JWT_TTL_SECONDS: "99999" }),
			),
			SECRET,
		).claims;
		expect(long.exp - long.iat).toBe(900);
	});
});

describe("mintBridgeJwt: identity validation", () => {
	it.each([
		["postgres"],
		["supabase_admin"],
		["authenticator"],
		["rds_superuser"],
		["pg_read_all_data"],
		[""],
		["SERVICE_ROLE"],
	])("rejects role %j", (role) => {
		expect(() => mintBridgeJwt({ role } as never, env())).toThrow(
			DbBackendConfigError,
		);
	});

	it("the role allowlist is frozen", () => {
		expect(Object.isFrozen(BRIDGE_ROLES)).toBe(true);
		expect(() =>
			(BRIDGE_ROLES as unknown as string[]).push("postgres"),
		).toThrow(TypeError);
		expect(() => mintBridgeJwt({ role: "postgres" } as never, env())).toThrow(
			DbBackendConfigError,
		);
	});

	it("authenticated requires a sub", () => {
		expect(() => mintBridgeJwt({ role: "authenticated" }, env())).toThrow(
			DbBackendConfigError,
		);
		expect(() =>
			mintBridgeJwt({ role: "authenticated", sub: "" }, env()),
		).toThrow(DbBackendConfigError);
	});

	it.each([
		"not-a-uuid",
		"22222222222242228222222222222222",
		"22222222-2222-4222-8222-22222222222",
		" 22222222-2222-4222-8222-222222222222",
		"22222222-2222-4222-8222-222222222222\n",
		"op@example.test",
	])("rejects a non-UUID sub %j without echoing it", (sub) => {
		let message = "";
		try {
			mintBridgeJwt({ role: "authenticated", sub }, env());
		} catch (error) {
			expect(error).toBeInstanceOf(DbBackendConfigError);
			message = (error as Error).message;
		}
		expect(message).toContain("sub");
		expect(message).not.toContain(sub.trim());
	});

	it("needs a secret of at least 32 characters (no echo)", () => {
		const short = "short-secret-value";
		let message = "";
		try {
			mintBridgeJwt({ role: "service_role" }, { BRIDGE_JWT_SECRET: short });
		} catch (error) {
			expect(error).toBeInstanceOf(DbBackendConfigError);
			message = (error as Error).message;
		}
		expect(message).toContain("BRIDGE_JWT_SECRET");
		expect(message).not.toContain(short);
	});
});

describe("mintBridgeJwt: cache per (role, sub) until 60 s before exp", () => {
	it("reuses the token, then re-mints at exp - 60 s", () => {
		const first = mintBridgeJwt({ role: "service_role" }, env());
		vi.advanceTimersByTime(1_000);
		expect(mintBridgeJwt({ role: "service_role" }, env())).toBe(first);
		// TTL 300: refresh boundary is iat + 240 s.
		const iat = Math.floor(T0 / 1000);
		vi.setSystemTime((iat + 240) * 1000 - 1);
		expect(mintBridgeJwt({ role: "service_role" }, env())).toBe(first);
		vi.setSystemTime((iat + 240) * 1000);
		const second = mintBridgeJwt({ role: "service_role" }, env());
		expect(second).not.toBe(first);
		const { claims } = verifyHs256(second, SECRET);
		expect(claims.iat).toBe(iat + 240);
		expect(claims.exp).toBe(iat + 540);
		// The refreshed token is cached in turn.
		vi.advanceTimersByTime(10_000);
		expect(mintBridgeJwt({ role: "service_role" }, env())).toBe(second);
	});

	it("keys the cache by role and sub", () => {
		const service = mintBridgeJwt({ role: "service_role" }, env());
		const userA = mintBridgeJwt({ role: "authenticated", sub: USER }, env());
		const userB = mintBridgeJwt(
			{ role: "authenticated", sub: OTHER_USER },
			env(),
		);
		const anon = mintBridgeJwt({ role: "anon" }, env());
		expect(new Set([service, userA, userB, anon]).size).toBe(4);
		vi.advanceTimersByTime(30_000);
		expect(mintBridgeJwt({ role: "authenticated", sub: USER }, env())).toBe(
			userA,
		);
		expect(verifyHs256(userB, SECRET).claims.sub).toBe(OTHER_USER);
	});

	it("a secret or TTL change never serves a token signed with the old config", () => {
		const first = mintBridgeJwt({ role: "service_role" }, env());
		const rotated = mintBridgeJwt(
			{ role: "service_role" },
			env({ BRIDGE_JWT_SECRET: OTHER_SECRET }),
		);
		expect(rotated).not.toBe(first);
		expect(() => verifyHs256(rotated, OTHER_SECRET)).not.toThrow();
		const shorter = mintBridgeJwt(
			{ role: "service_role" },
			env({ BRIDGE_JWT_SECRET: OTHER_SECRET, BRIDGE_JWT_TTL_SECONDS: "120" }),
		);
		const { claims } = verifyHs256(shorter, OTHER_SECRET);
		expect(claims.exp - claims.iat).toBe(120);
	});

	it("TTL 60 leaves no reuse window: every call mints a fresh iat", () => {
		const ttl60 = env({ BRIDGE_JWT_TTL_SECONDS: "60" });
		const first = mintBridgeJwt({ role: "service_role" }, ttl60);
		vi.advanceTimersByTime(1_000);
		const second = mintBridgeJwt({ role: "service_role" }, ttl60);
		expect(verifyHs256(second, SECRET).claims.iat).toBe(
			verifyHs256(first, SECRET).claims.iat + 1,
		);
	});

	const subOf = (index: number) =>
		`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
	const userToken = (index: number) =>
		mintBridgeJwt({ role: "authenticated", sub: subOf(index) }, env());
	const iatOf = (token: string) => verifyHs256(token, SECRET).claims.iat;

	it("holds at most 1,000 tokens: the 1,001st distinct identity clears the cache", () => {
		const iat = Math.floor(T0 / 1000);
		const first = userToken(0);
		expect(iatOf(first)).toBe(iat);
		vi.advanceTimersByTime(1_000);
		for (let index = 1; index < 1_000; index++) userToken(index);
		// 1,000 live tokens: identity 0 is still served from the cache.
		expect(userToken(0)).toBe(first);
		userToken(1_000);
		// A 1,001st distinct identity found the cache full of live tokens and
		// cleared it, so identity 0 is minted again with the current iat.
		const again = userToken(0);
		expect(again).not.toBe(first);
		expect(iatOf(again)).toBe(iat + 1);
	});

	it("a full cache drops expired tokens first and keeps the live ones", () => {
		const iat = Math.floor(T0 / 1000);
		userToken(0);
		// TTL 300: identity 0 is due for refresh at iat + 240 s.
		vi.setSystemTime((iat + 240) * 1000);
		const live = userToken(1);
		for (let index = 2; index < 1_000; index++) userToken(index);
		vi.advanceTimersByTime(1_000);
		userToken(1_000);
		// Only the expired entry was dropped: identity 1 keeps its token.
		expect(userToken(1)).toBe(live);
		expect(iatOf(live)).toBe(iat + 240);
	});
});
