import { NextResponse } from "next/server";
import { describe, expect, it } from "vitest";
import {
	clearCognitoCookies,
	clearRecoveryCookie,
	cognitoCookieName,
	cognitoCookieOptions,
	createCookieRecorder,
	readCognitoCookies,
	readRecoveryCookie,
	writeCognitoSessionCookies,
	writeRecoveryCookie,
} from "./cookies";
import {
	createTestCookieJar,
	createTestSigningKey,
	signTestJwt,
} from "./test-fixtures";

const PRODUCTION = { NODE_ENV: "production" } as const;
const DEVELOPMENT = { NODE_ENV: "development" } as const;
const THIRTY_DAYS = 30 * 24 * 60 * 60;

// JWS-shaped (header.payload.signature) without looking like a real token.
const ACCESS = ["header", "payload", "signature"].join(".");
const REFRESH = "test-refresh.a.iv.ciphertext.tag";
const USERNAME = "0bc02321-1509-4e19-a267-26c34e6352b2";

describe("Cognito cookie names and attributes (ADR §3.3)", () => {
	it("uses __Host- names in production", () => {
		expect(cognitoCookieName("auth", PRODUCTION)).toBe("__Host-sb-auth");
		expect(cognitoCookieName("refresh", PRODUCTION)).toBe("__Host-sb-refresh");
		expect(cognitoCookieName("recovery", PRODUCTION)).toBe(
			"__Host-sb-recovery",
		);
	});

	it("drops the prefix outside production (http dev)", () => {
		for (const env of [DEVELOPMENT, { NODE_ENV: "test" }, {}]) {
			expect(cognitoCookieName("auth", env)).toBe("sb-auth");
			expect(cognitoCookieName("refresh", env)).toBe("sb-refresh");
			expect(cognitoCookieName("recovery", env)).toBe("sb-recovery");
		}
	});

	it("is HttpOnly, Secure, SameSite=Lax, Path=/ with the ADR max-ages in production", () => {
		expect(cognitoCookieOptions("auth", PRODUCTION)).toEqual({
			httpOnly: true,
			secure: true,
			sameSite: "lax",
			path: "/",
			maxAge: THIRTY_DAYS,
		});
		expect(cognitoCookieOptions("refresh", PRODUCTION).maxAge).toBe(
			THIRTY_DAYS,
		);
		expect(cognitoCookieOptions("recovery", PRODUCTION).maxAge).toBe(900);
	});

	it("is not Secure outside production", () => {
		expect(cognitoCookieOptions("auth", DEVELOPMENT)).toEqual({
			httpOnly: true,
			secure: false,
			sameSite: "lax",
			path: "/",
			maxAge: THIRTY_DAYS,
		});
	});

	it("serialises to a valid __Host- Set-Cookie (no Domain, Secure, HttpOnly)", () => {
		const response = NextResponse.next();
		writeCognitoSessionCookies(
			response.cookies,
			{ accessToken: ACCESS, refreshToken: REFRESH },
			PRODUCTION,
		);
		const header = response.headers.get("set-cookie") ?? "";
		const [auth, refresh] = header.split(/,\s*(?=__Host-)/);

		for (const cookie of [auth, refresh]) {
			expect(cookie).toMatch(/; Path=\/(;|$)/);
			expect(cookie).toContain("; Secure");
			expect(cookie).toContain("; HttpOnly");
			expect(cookie).toMatch(/; SameSite=lax/i);
			expect(cookie).toContain(`; Max-Age=${THIRTY_DAYS}`);
			expect(cookie).not.toMatch(/Domain=/i);
		}
		expect(auth).toMatch(/^__Host-sb-auth=/);
		expect(refresh).toMatch(/^__Host-sb-refresh=/);
	});
});

describe("reading and writing the session cookies", () => {
	it("round-trips the access and refresh tokens", () => {
		const jar = createTestCookieJar();
		writeCognitoSessionCookies(
			jar,
			{ accessToken: ACCESS, refreshToken: REFRESH },
			PRODUCTION,
		);
		expect(readCognitoCookies(jar, PRODUCTION)).toEqual({
			accessToken: ACCESS,
			refreshToken: REFRESH,
		});
	});

	it("leaves the refresh cookie alone when no new refresh token is given", () => {
		const jar = createTestCookieJar({ "__Host-sb-refresh": REFRESH });
		writeCognitoSessionCookies(jar, { accessToken: ACCESS }, PRODUCTION);
		expect(jar.sets.map((set) => set.name)).toEqual(["__Host-sb-auth"]);
		expect(readCognitoCookies(jar, PRODUCTION).refreshToken).toBe(REFRESH);
	});

	it("ignores unprefixed cookies in production (sibling-subdomain injection)", () => {
		const jar = createTestCookieJar({
			"sb-auth": ACCESS,
			"sb-refresh": REFRESH,
		});
		expect(readCognitoCookies(jar, PRODUCTION)).toEqual({
			accessToken: null,
			refreshToken: null,
		});
	});

	it("treats empty, oversized or malformed values as absent", () => {
		const cases = [
			{ "sb-auth": "", "sb-refresh": "" },
			{
				"sb-auth": `${ACCESS}${"a".repeat(5000)}`,
				"sb-refresh": "x".repeat(5000),
			},
			{ "sb-auth": "not-a-jwt", "sb-refresh": "has spaces in it" },
			{ "sb-auth": "a.b.c.d", "sb-refresh": "semi;colon" },
		];
		for (const values of cases) {
			expect(
				readCognitoCookies(createTestCookieJar(values), DEVELOPMENT),
			).toEqual({ accessToken: null, refreshToken: null });
		}
	});

	it("accepts a real signed JWT as the access cookie", () => {
		const jwt = signTestJwt({ sub: "x" }, createTestSigningKey());
		const jar = createTestCookieJar({ "sb-auth": jwt });
		expect(readCognitoCookies(jar, DEVELOPMENT).accessToken).toBe(jwt);
	});

	it("clears the access and refresh cookies (Max-Age=0) but not the recovery cookie", () => {
		const jar = createTestCookieJar({
			"__Host-sb-auth": ACCESS,
			"__Host-sb-refresh": REFRESH,
			"__Host-sb-recovery": "x",
		});
		clearCognitoCookies(jar, PRODUCTION);
		expect(jar.sets).toEqual([
			{
				name: "__Host-sb-auth",
				value: "",
				options: { ...cognitoCookieOptions("auth", PRODUCTION), maxAge: 0 },
			},
			{
				name: "__Host-sb-refresh",
				value: "",
				options: { ...cognitoCookieOptions("refresh", PRODUCTION), maxAge: 0 },
			},
		]);
		expect(jar.values.has("__Host-sb-recovery")).toBe(true);
	});

	it("records writes for later replay", () => {
		const recorder = createCookieRecorder();
		writeCognitoSessionCookies(recorder, { accessToken: ACCESS }, DEVELOPMENT);
		expect(recorder.writes).toEqual([
			{
				name: "sb-auth",
				value: ACCESS,
				options: cognitoCookieOptions("auth", DEVELOPMENT),
			},
		]);
	});
});

describe("recovery cookie (base64url JSON {u, c})", () => {
	it("round-trips a username and code", () => {
		const jar = createTestCookieJar();
		writeRecoveryCookie(
			jar,
			{ username: USERNAME, code: "123456" },
			PRODUCTION,
		);

		const [write] = jar.sets;
		expect(write?.name).toBe("__Host-sb-recovery");
		expect(write?.options).toEqual(
			cognitoCookieOptions("recovery", PRODUCTION),
		);
		expect(
			JSON.parse(Buffer.from(write?.value ?? "", "base64url").toString()),
		).toEqual({
			u: USERNAME,
			c: "123456",
		});
		expect(readRecoveryCookie(jar, PRODUCTION)).toEqual({
			username: USERNAME,
			code: "123456",
		});
	});

	it.each([
		["not base64url JSON", "%%%"],
		["JSON array", Buffer.from("[1,2]").toString("base64url")],
		[
			"missing code",
			Buffer.from(JSON.stringify({ u: USERNAME })).toString("base64url"),
		],
		[
			"non-UUID user",
			Buffer.from(
				JSON.stringify({ u: "operator@example.test", c: "123456" }),
			).toString("base64url"),
		],
		[
			"non-numeric code",
			Buffer.from(JSON.stringify({ u: USERNAME, c: "12ab56" })).toString(
				"base64url",
			),
		],
		[
			"short code",
			Buffer.from(JSON.stringify({ u: USERNAME, c: "123" })).toString(
				"base64url",
			),
		],
		[
			"extra keys",
			Buffer.from(
				JSON.stringify({ u: USERNAME, c: "123456", next: "//evil.test" }),
			).toString("base64url"),
		],
		["oversized", "a".repeat(600)],
	])("rejects a %s value on read", (_label, value) => {
		const jar = createTestCookieJar({ "sb-recovery": value });
		expect(readRecoveryCookie(jar, DEVELOPMENT)).toBeNull();
	});

	it("refuses to write a malformed value", () => {
		const jar = createTestCookieJar();
		expect(() =>
			writeRecoveryCookie(
				jar,
				{ username: "nope", code: "123456" },
				DEVELOPMENT,
			),
		).toThrow();
		expect(() =>
			writeRecoveryCookie(
				jar,
				{ username: USERNAME, code: "abc" },
				DEVELOPMENT,
			),
		).toThrow();
		expect(jar.sets).toEqual([]);
	});

	it("clears the recovery cookie", () => {
		const jar = createTestCookieJar({ "sb-recovery": "x" });
		clearRecoveryCookie(jar, DEVELOPMENT);
		expect(jar.sets).toEqual([
			{
				name: "sb-recovery",
				value: "",
				options: {
					...cognitoCookieOptions("recovery", DEVELOPMENT),
					maxAge: 0,
				},
			},
		]);
	});
});
