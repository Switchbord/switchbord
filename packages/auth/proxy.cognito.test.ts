/**
 * BORD-1112: the cognito branch of updateSession() (apps/app proxy).
 * Real NextRequest/NextResponse; tokens from a local RSA key + injected JWKS.
 */
import { NotAuthorizedException } from "@aws-sdk/client-cognito-identity-provider";
import { NextRequest } from "next/server";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { type CognitoClient, setCognitoClientForTests } from "./cognito/client";
import {
	accessTokenClaims,
	createTestSigningKey,
	nowInSeconds,
	signTestJwt,
	TEST_COGNITO_ENV,
	TEST_UID,
	type TestSigningKey,
	testJwks,
	testRefreshToken,
} from "./cognito/test-fixtures";
import { setCognitoJwksSourceForTests } from "./cognito/verify";
import { updateSession } from "./proxy";

const REFRESH = testRefreshToken("proxy");
let key: TestSigningKey;
let send: ReturnType<typeof vi.fn>;

const token = (overrides: Record<string, unknown> = {}) =>
	signTestJwt(accessTokenClaims(overrides), key);
const expiredToken = () => {
	const now = nowInSeconds();
	return token({ iat: now - 1000, exp: now - 5 });
};
const requestWith = (cookies: Record<string, string>) =>
	new NextRequest(new URL("https://app.switchbord.test/inbox"), {
		headers: {
			cookie: Object.entries(cookies)
				.map(([name, value]) => `${name}=${value}`)
				.join("; "),
		},
	});

beforeAll(() => {
	key = createTestSigningKey("proxy-key");
});

beforeEach(() => {
	vi.stubEnv("AUTH_BACKEND", "Cognito");
	for (const [name, value] of Object.entries(TEST_COGNITO_ENV)) {
		vi.stubEnv(name, value);
	}
	vi.stubEnv("NODE_ENV", "production");
	setCognitoJwksSourceForTests(async () => testJwks(key));
	send = vi.fn(async () => {
		throw new Error("unexpected Cognito call");
	});
	setCognitoClientForTests({ send } as unknown as CognitoClient);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	setCognitoJwksSourceForTests(null);
	setCognitoClientForTests(null);
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("updateSession() with AUTH_BACKEND=cognito (BORD-1112)", () => {
	it("returns the uid for a valid access cookie without touching cookies", async () => {
		const result = await updateSession(
			requestWith({ "__Host-sb-auth": token() }),
		);

		expect(result.userId).toBe(TEST_UID);
		expect(result.degraded).toBe(false);
		expect(result.degradedReason).toBeNull();
		expect(result.response.headers.get("x-auth-degraded")).toBeNull();
		expect(result.response.headers.get("set-cookie")).toBeNull();
		expect(send).not.toHaveBeenCalled();
	});

	it("is signed out (not degraded) without cookies", async () => {
		const result = await updateSession(requestWith({}));
		expect(result).toMatchObject({
			userId: null,
			degraded: false,
			degradedReason: null,
		});
	});

	it("ignores the unprefixed cookie name in production", async () => {
		const result = await updateSession(requestWith({ "sb-auth": token() }));
		expect(result.userId).toBeNull();
	});

	it("refreshes, sets the new cookie on the response and forwards it on the request", async () => {
		const fresh = token();
		send.mockResolvedValueOnce({
			AuthenticationResult: { AccessToken: fresh },
		});
		const request = requestWith({
			"__Host-sb-auth": expiredToken(),
			"__Host-sb-refresh": REFRESH,
		});

		const result = await updateSession(request);

		expect(result.userId).toBe(TEST_UID);
		expect(result.degraded).toBe(false);
		const cookie = result.response.cookies.get("__Host-sb-auth");
		expect(cookie).toMatchObject({
			value: fresh,
			httpOnly: true,
			secure: true,
			sameSite: "lax",
			path: "/",
			maxAge: 30 * 24 * 60 * 60,
		});
		// Downstream Server Components read the refreshed token.
		expect(request.cookies.get("__Host-sb-auth")?.value).toBe(fresh);
		expect(
			result.response.headers.get("x-middleware-request-cookie") ?? "",
		).toContain(fresh);
	});

	it("clears the cookies when the refresh token is revoked", async () => {
		send.mockRejectedValueOnce(
			new NotAuthorizedException({
				message: "Refresh Token has been revoked",
				$metadata: { httpStatusCode: 400 },
			}),
		);
		const request = requestWith({
			"__Host-sb-auth": expiredToken(),
			"__Host-sb-refresh": REFRESH,
		});

		const result = await updateSession(request);

		expect(result).toMatchObject({ userId: null, degraded: false });
		const setCookie = result.response.headers.get("set-cookie") ?? "";
		expect(setCookie).toContain("__Host-sb-auth=;");
		expect(setCookie).toContain("__Host-sb-refresh=;");
		expect(setCookie).toContain("Max-Age=0");
		expect(request.cookies.has("__Host-sb-auth")).toBe(false);
		expect(request.cookies.has("__Host-sb-refresh")).toBe(false);
	});

	it("stamps x-auth-degraded and keeps the cookies when the refresh times out", async () => {
		vi.stubEnv("AUTH_PROXY_GETUSER_TIMEOUT_MS", "250");
		send.mockImplementationOnce(() => new Promise(() => undefined));

		const result = await updateSession(
			requestWith({
				"__Host-sb-auth": expiredToken(),
				"__Host-sb-refresh": REFRESH,
			}),
		);

		expect(result.userId).toBeNull();
		expect(result.degraded).toBe(true);
		expect(result.degradedReason).toBe("timeout");
		expect(result.response.headers.get("x-auth-degraded")).toBe("1");
		expect(result.response.headers.get("x-auth-degraded-reason")).toBe(
			"timeout",
		);
		expect(result.response.headers.get("set-cookie")).toBeNull();
	});

	it("stamps x-auth-degraded=error when Cognito is misconfigured", async () => {
		vi.stubEnv("COGNITO_REGION", "us-east-1");
		const result = await updateSession(
			requestWith({ "__Host-sb-auth": token() }),
		);
		expect(result.userId).toBeNull();
		expect(result.degradedReason).toBe("error");
		expect(result.response.headers.get("x-auth-degraded-reason")).toBe("error");
		const warnings = vi.mocked(console.warn).mock.calls.flat().join(" ");
		expect(warnings).toContain("[auth/proxy]");
		expect(warnings).not.toContain("us-east-1");
	});
});
