/**
 * BORD-1112: the one session resolver behind auth() and updateSession():
 * verify -> refresh if needed -> cookies to write/clear + a degraded reason.
 */
import { NotAuthorizedException } from "@aws-sdk/client-cognito-identity-provider";
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { type CognitoClient, setCognitoClientForTests } from "./client";
import { cognitoCookieOptions } from "./cookies";
import { REFRESH_LEEWAY_SECONDS, resolveCognitoSession } from "./session";
import {
	accessTokenClaims,
	createTestCookieJar,
	createTestSigningKey,
	nowInSeconds,
	signTestJwt,
	TEST_COGNITO_CONFIG,
	TEST_COGNITO_ENV,
	TEST_UID,
	type TestSigningKey,
	testJwks,
	testRefreshToken,
} from "./test-fixtures";
import { setCognitoJwksSourceForTests } from "./verify";

const DEV = { ...TEST_COGNITO_ENV, NODE_ENV: "development" };
const PROD = { ...TEST_COGNITO_ENV, NODE_ENV: "production" };
const REFRESH = testRefreshToken("session");

let key: TestSigningKey;
let jwksAvailable: boolean;
let send: ReturnType<typeof vi.fn>;

const token = (overrides: Record<string, unknown> = {}) =>
	signTestJwt(accessTokenClaims(overrides), key);
const expiredToken = () => {
	const now = nowInSeconds();
	return token({ iat: now - 1000, exp: now - 5 });
};
const refreshedWith = (accessToken: string, refreshToken?: string) =>
	send.mockResolvedValueOnce({
		AuthenticationResult: {
			AccessToken: accessToken,
			ExpiresIn: 900,
			...(refreshToken ? { RefreshToken: refreshToken } : {}),
		},
	});

beforeAll(() => {
	key = createTestSigningKey("session-key");
});

beforeEach(() => {
	jwksAvailable = true;
	setCognitoJwksSourceForTests(async () => {
		if (!jwksAvailable) {
			throw new Error("connect ETIMEDOUT");
		}
		return testJwks(key);
	});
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

describe("resolveCognitoSession (BORD-1112)", () => {
	it("is signed out with no Cognito call and no config read when there are no cookies", async () => {
		const result = await resolveCognitoSession({
			cookies: createTestCookieJar(),
			env: { NODE_ENV: "development" },
		});
		expect(result).toEqual({
			identity: null,
			accessToken: null,
			cookieWrites: [],
			degradedReason: null,
			outcome: "none",
		});
		expect(send).not.toHaveBeenCalled();
	});

	it("accepts a valid access token without refreshing", async () => {
		const access = token();
		const result = await resolveCognitoSession({
			cookies: createTestCookieJar({
				"sb-auth": access,
				"sb-refresh": REFRESH,
			}),
			env: DEV,
		});
		expect(result.outcome).toBe("valid");
		expect(result.identity?.uid).toBe(TEST_UID);
		expect(result.accessToken).toBe(access);
		expect(result.cookieWrites).toEqual([]);
		expect(send).not.toHaveBeenCalled();
	});

	it("refreshes an expired access token and rewrites the cookie (production attributes)", async () => {
		const fresh = token();
		refreshedWith(fresh);
		const result = await resolveCognitoSession({
			cookies: createTestCookieJar({
				"__Host-sb-auth": expiredToken(),
				"__Host-sb-refresh": REFRESH,
			}),
			env: PROD,
		});

		expect(result.outcome).toBe("refreshed");
		expect(result.identity?.uid).toBe(TEST_UID);
		expect(result.accessToken).toBe(fresh);
		expect(result.degradedReason).toBeNull();
		expect(result.cookieWrites).toEqual([
			{
				name: "__Host-sb-auth",
				value: fresh,
				options: cognitoCookieOptions("auth", PROD),
			},
		]);
		expect(send).toHaveBeenCalledTimes(1);
	});

	it(`refreshes a token that expires in less than ${REFRESH_LEEWAY_SECONDS}s`, async () => {
		const now = nowInSeconds();
		refreshedWith(token());
		const result = await resolveCognitoSession({
			cookies: createTestCookieJar({
				"sb-auth": token({ exp: now + 30 }),
				"sb-refresh": REFRESH,
			}),
			env: DEV,
		});
		expect(result.outcome).toBe("refreshed");
		expect(send).toHaveBeenCalledTimes(1);
	});

	it("keeps a still-valid expiring token when the refresh is unavailable", async () => {
		const now = nowInSeconds();
		const expiring = token({ exp: now + 30 });
		send.mockImplementationOnce(async () => {
			throw new TypeError("fetch failed");
		});
		const result = await resolveCognitoSession({
			cookies: createTestCookieJar({
				"sb-auth": expiring,
				"sb-refresh": REFRESH,
			}),
			env: DEV,
		});
		expect(result.outcome).toBe("valid");
		expect(result.identity?.uid).toBe(TEST_UID);
		expect(result.accessToken).toBe(expiring);
		expect(result.cookieWrites).toEqual([]);
		expect(result.degradedReason).toBeNull();
	});

	it("refreshes when only the refresh cookie is present", async () => {
		refreshedWith(token());
		const result = await resolveCognitoSession({
			cookies: createTestCookieJar({ "sb-refresh": REFRESH }),
			env: DEV,
		});
		expect(result.outcome).toBe("refreshed");
		expect(result.identity?.uid).toBe(TEST_UID);
	});

	it("writes both cookies when Cognito rotates the refresh token", async () => {
		const fresh = token();
		refreshedWith(fresh, "rotated.refresh.token");
		const result = await resolveCognitoSession({
			cookies: createTestCookieJar({
				"sb-auth": expiredToken(),
				"sb-refresh": REFRESH,
			}),
			env: DEV,
		});
		expect(
			result.cookieWrites.map((write) => [write.name, write.value]),
		).toEqual([
			["sb-auth", fresh],
			["sb-refresh", "rotated.refresh.token"],
		]);
	});

	it("clears the session cookies when the refresh token is revoked", async () => {
		send.mockRejectedValueOnce(
			new NotAuthorizedException({
				message: "Refresh Token has been revoked",
				$metadata: { httpStatusCode: 400 },
			}),
		);
		const result = await resolveCognitoSession({
			cookies: createTestCookieJar({
				"__Host-sb-auth": expiredToken(),
				"__Host-sb-refresh": REFRESH,
			}),
			env: PROD,
		});
		expect(result).toMatchObject({
			identity: null,
			accessToken: null,
			degradedReason: null,
			outcome: "revoked",
		});
		expect(result.cookieWrites).toEqual([
			{
				name: "__Host-sb-auth",
				value: "",
				options: { ...cognitoCookieOptions("auth", PROD), maxAge: 0 },
			},
			{
				name: "__Host-sb-refresh",
				value: "",
				options: { ...cognitoCookieOptions("refresh", PROD), maxAge: 0 },
			},
		]);
	});

	it("is signed out but keeps the cookies when the refresh times out (degraded)", async () => {
		vi.stubEnv("AUTH_PROXY_GETUSER_TIMEOUT_MS", "250");
		send.mockImplementationOnce(() => new Promise(() => undefined));
		const result = await resolveCognitoSession({
			cookies: createTestCookieJar({
				"sb-auth": expiredToken(),
				"sb-refresh": REFRESH,
			}),
			env: DEV,
		});
		expect(result).toEqual({
			identity: null,
			accessToken: null,
			cookieWrites: [],
			degradedReason: "timeout",
			outcome: "unavailable",
		});
		const warnings = vi.mocked(console.warn).mock.calls.flat().join(" ");
		expect(warnings).toContain("[auth/cognito]");
		expect(warnings).not.toContain(REFRESH);
	});

	it("is signed out but keeps the cookies when Cognito is unreachable (degraded)", async () => {
		send.mockRejectedValueOnce(new TypeError("fetch failed"));
		const result = await resolveCognitoSession({
			cookies: createTestCookieJar({ "sb-refresh": REFRESH }),
			env: DEV,
		});
		expect(result.identity).toBeNull();
		expect(result.cookieWrites).toEqual([]);
		expect(result.degradedReason).toBe("error");
	});

	it("clears a rejected access cookie when there is no refresh cookie", async () => {
		const result = await resolveCognitoSession({
			cookies: createTestCookieJar({
				"sb-auth": token({ client_id: "otherclient0123456789abcd" }),
			}),
			env: DEV,
		});
		expect(result.identity).toBeNull();
		expect(result.outcome).toBe("invalid");
		expect(
			result.cookieWrites.map((write) => [write.name, write.options.maxAge]),
		).toEqual([
			["sb-auth", 0],
			["sb-refresh", 0],
		]);
		expect(send).not.toHaveBeenCalled();
	});

	it.each([
		["missing", undefined],
		["not a UUID", "operator@example.test"],
	])("is signed out when the refreshed token's uid is %s", async (_label, uid) => {
		refreshedWith(token({ uid }));
		const result = await resolveCognitoSession({
			cookies: createTestCookieJar({
				"sb-auth": token({ uid }),
				"sb-refresh": REFRESH,
			}),
			env: DEV,
		});
		expect(result.identity).toBeNull();
		expect(result.accessToken).toBeNull();
		expect(result.outcome).toBe("invalid");
		expect(
			result.cookieWrites.every((write) => write.options.maxAge === 0),
		).toBe(true);
	});

	it("does not refresh or clear anything while the JWKS is unreachable", async () => {
		jwksAvailable = false;
		const result = await resolveCognitoSession({
			cookies: createTestCookieJar({
				"sb-auth": token(),
				"sb-refresh": REFRESH,
			}),
			env: DEV,
		});
		expect(result).toEqual({
			identity: null,
			accessToken: null,
			cookieWrites: [],
			degradedReason: "error",
			outcome: "unavailable",
		});
		expect(send).not.toHaveBeenCalled();
	});

	it("uses the injected config when given", async () => {
		const result = await resolveCognitoSession({
			cookies: createTestCookieJar({ "sb-auth": token() }),
			config: TEST_COGNITO_CONFIG,
			env: { NODE_ENV: "development" },
		});
		expect(result.identity?.uid).toBe(TEST_UID);
	});
});
