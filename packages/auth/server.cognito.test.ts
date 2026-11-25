/**
 * BORD-1112: the cognito branch of auth() and getSessionAccessToken().
 * A cookie jar stands in for `next/headers`; tokens are signed by a local RSA
 * key and verified against an injected JWKS; a fake replaces Cognito.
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
import { type CognitoClient, setCognitoClientForTests } from "./cognito/client";
import {
	accessTokenClaims,
	createTestSigningKey,
	nowInSeconds,
	signTestJwt,
	TEST_COGNITO_ENV,
	TEST_EMAIL,
	TEST_UID,
	type TestSigningKey,
	testJwks,
	testRefreshToken,
} from "./cognito/test-fixtures";
import { setCognitoJwksSourceForTests } from "./cognito/verify";
import { auth, getSessionAccessToken } from "./server";

const { jar } = vi.hoisted(() => ({
	jar: {
		values: new Map<string, string>(),
		sets: [] as {
			name: string;
			value: string;
			options?: { maxAge?: number };
		}[],
		/** Server Components cannot set cookies; Next throws. */
		readOnly: false,
	},
}));

vi.mock("server-only", () => ({}));

vi.mock("next/headers", () => ({
	cookies: async () => ({
		get: (name: string) =>
			jar.values.has(name) ? { name, value: jar.values.get(name) } : undefined,
		getAll: () => [...jar.values].map(([name, value]) => ({ name, value })),
		set: (name: string, value: string, options?: { maxAge?: number }) => {
			if (jar.readOnly) {
				throw new Error(
					"Cookies can only be modified in a Server Action or Route Handler.",
				);
			}
			jar.sets.push({ name, value, options });
			if (options?.maxAge === 0) {
				jar.values.delete(name);
			} else {
				jar.values.set(name, value);
			}
		},
	}),
}));

const REFRESH = testRefreshToken("server");
let key: TestSigningKey;
let send: ReturnType<typeof vi.fn>;

const token = (overrides: Record<string, unknown> = {}) =>
	signTestJwt(accessTokenClaims(overrides), key);
const expiredToken = () => {
	const now = nowInSeconds();
	return token({ iat: now - 1000, exp: now - 5 });
};

beforeAll(() => {
	key = createTestSigningKey("server-key");
});

beforeEach(() => {
	vi.stubEnv("AUTH_BACKEND", "cognito");
	for (const [name, value] of Object.entries(TEST_COGNITO_ENV)) {
		vi.stubEnv(name, value);
	}
	vi.stubEnv("NODE_ENV", "development");
	jar.values.clear();
	jar.sets = [];
	jar.readOnly = false;
	setCognitoJwksSourceForTests(async () => testJwks(key));
	send = vi.fn(async () => {
		throw new Error("unexpected Cognito call");
	});
	setCognitoClientForTests({ send } as unknown as CognitoClient);
	vi.stubGlobal(
		"fetch",
		vi.fn(() => {
			throw new Error("network access is not allowed in this test");
		}),
	);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	setCognitoJwksSourceForTests(null);
	setCognitoClientForTests(null);
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("auth() with AUTH_BACKEND=cognito (BORD-1112)", () => {
	it("returns the verified uid and a Supabase-shaped user", async () => {
		jar.values.set("sb-auth", token());

		const state = await auth();

		expect(state.userId).toBe(TEST_UID);
		expect(state.user).toMatchObject({
			id: TEST_UID,
			email: TEST_EMAIL,
			aud: "authenticated",
			role: "authenticated",
			user_metadata: { first_name: "Test", last_name: "Operator" },
		});
		expect(Boolean(state.user?.email_confirmed_at)).toBe(true);
		expect(state).not.toHaveProperty("session");
		expect(send).not.toHaveBeenCalled();
		expect(fetch).not.toHaveBeenCalled();
	});

	it("hides an unverified email", async () => {
		jar.values.set("sb-auth", token({ sb_email_verified: false }));
		const state = await auth();
		expect(state.userId).toBe(TEST_UID);
		expect(state.user?.email).toBeUndefined();
		expect(state.user?.email_confirmed_at).toBeUndefined();
	});

	it("refreshes an expired token and writes the new cookie where the context allows it", async () => {
		const fresh = token();
		jar.values.set("sb-auth", expiredToken());
		jar.values.set("sb-refresh", REFRESH);
		send.mockResolvedValueOnce({
			AuthenticationResult: { AccessToken: fresh },
		});

		const state = await auth();

		expect(state.userId).toBe(TEST_UID);
		expect(jar.sets.map((set) => set.name)).toEqual(["sb-auth"]);
		expect(jar.values.get("sb-auth")).toBe(fresh);
	});

	it("swallows the cookie write error in a Server Component and still returns the user", async () => {
		jar.readOnly = true;
		jar.values.set("sb-auth", expiredToken());
		jar.values.set("sb-refresh", REFRESH);
		send.mockResolvedValueOnce({
			AuthenticationResult: { AccessToken: token() },
		});

		await expect(auth()).resolves.toMatchObject({ userId: TEST_UID });
	});

	it("is signed out and clears the cookies when the refresh token is revoked", async () => {
		jar.values.set("sb-auth", expiredToken());
		jar.values.set("sb-refresh", REFRESH);
		send.mockRejectedValueOnce(
			new NotAuthorizedException({
				message: "Refresh Token has been revoked",
				$metadata: { httpStatusCode: 400 },
			}),
		);

		await expect(auth()).resolves.toEqual({ userId: null, user: null });
		expect(jar.values.has("sb-auth")).toBe(false);
		expect(jar.values.has("sb-refresh")).toBe(false);
	});

	it("is signed out with the cookies kept when the refresh times out", async () => {
		vi.stubEnv("AUTH_PROXY_GETUSER_TIMEOUT_MS", "250");
		jar.values.set("sb-auth", expiredToken());
		jar.values.set("sb-refresh", REFRESH);
		send.mockImplementationOnce(() => new Promise(() => undefined));

		await expect(auth()).resolves.toEqual({ userId: null, user: null });
		expect(jar.sets).toEqual([]);
		expect(jar.values.get("sb-refresh")).toBe(REFRESH);
	});

	it("is signed out for a token without a valid uid", async () => {
		jar.values.set("sb-auth", token({ uid: "not-a-uuid" }));
		await expect(auth()).resolves.toEqual({ userId: null, user: null });
	});

	it("ignores Supabase session cookies entirely in cognito mode", async () => {
		jar.values.set("sb-bord1112-auth-token", "base64-e30");
		await expect(auth()).resolves.toEqual({ userId: null, user: null });
		expect(fetch).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});

	it("fails closed without throwing when the Cognito config is missing", async () => {
		vi.stubEnv("COGNITO_USER_POOL_ID", "");
		jar.values.set("sb-auth", token());
		await expect(auth()).resolves.toEqual({ userId: null, user: null });
	});
});

describe("getSessionAccessToken() (RT P3 hand-off)", () => {
	it("returns the verified access token and its expiry in cognito mode", async () => {
		const now = nowInSeconds();
		const access = token({ exp: now + 600 });
		jar.values.set("sb-auth", access);
		await expect(getSessionAccessToken()).resolves.toEqual({
			token: access,
			expiresAt: now + 600,
		});
	});

	it("returns the refreshed token when the cookie token expired", async () => {
		const fresh = token();
		jar.values.set("sb-auth", expiredToken());
		jar.values.set("sb-refresh", REFRESH);
		send.mockResolvedValueOnce({
			AuthenticationResult: { AccessToken: fresh },
		});
		await expect(getSessionAccessToken()).resolves.toMatchObject({
			token: fresh,
		});
	});

	it("returns null when signed out", async () => {
		await expect(getSessionAccessToken()).resolves.toBeNull();
		jar.values.set("sb-auth", token({ role: "service_role" }));
		await expect(getSessionAccessToken()).resolves.toBeNull();
	});

	it("returns null in supabase mode, even with a valid Cognito cookie", async () => {
		vi.stubEnv("AUTH_BACKEND", "");
		jar.values.set("sb-auth", token());
		await expect(getSessionAccessToken()).resolves.toBeNull();
	});
});
