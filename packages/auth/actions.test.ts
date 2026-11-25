/**
 * BORD-1112 (task spec B1 item 6): the cognito server actions. A cookie jar
 * stands in for `next/headers`, a fake replaces Cognito, and access tokens are
 * signed by a local RSA key and verified against an injected JWKS.
 */
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

const { jar } = vi.hoisted(() => ({
	jar: {
		values: new Map<string, string>(),
		sets: [] as {
			name: string;
			value: string;
			options?: { maxAge?: number };
		}[],
	},
}));

vi.mock("next/headers", () => ({
	cookies: async () => ({
		get: (name: string) =>
			jar.values.has(name) ? { name, value: jar.values.get(name) } : undefined,
		getAll: () => [...jar.values].map(([name, value]) => ({ name, value })),
		set: (name: string, value: string, options?: { maxAge?: number }) => {
			jar.sets.push({ name, value, options });
			if (options?.maxAge === 0) {
				jar.values.delete(name);
			} else {
				jar.values.set(name, value);
			}
		},
	}),
}));

import {
	getPasswordRecoveryStateAction,
	getSessionEmailAction,
	requestPasswordResetAction,
	signInAction,
	signOutAction,
	signUpAction,
	updatePasswordAction,
} from "./actions";
import type { CognitoAdminClient } from "./cognito/admin";
import { createCookieRecorder, writeRecoveryCookie } from "./cognito/cookies";
import {
	cognitoError,
	createFakeCognito,
	type FakeCognito,
	type FakeCognitoInput,
} from "./cognito/fake-cognito";
import { setCognitoFlowDepsForTests } from "./cognito/flows";
import {
	accessTokenClaims,
	createTestSigningKey,
	signTestJwt,
	TEST_COGNITO_ENV,
	TEST_COGNITO_SUB,
	TEST_EMAIL,
	TEST_USER_POOL_ID,
	type TestSigningKey,
	testJwks,
	testRefreshToken,
} from "./cognito/test-fixtures";
import { setCognitoJwksSourceForTests } from "./cognito/verify";

// NODE_ENV=test: unprefixed, non-Secure cookie names.
const AUTH = "sb-auth";
const REFRESH = "sb-refresh";
const RECOVERY = "sb-recovery";
const GENERIC = "Something went wrong. Please try again.";
const MINTED_UID = "5b0b5d2c-8f0e-4a43-9a43-2f6b8c1d9e10";
const VICTIM_UID = "11111111-2222-4333-8444-555555555555";
const PASSWORD = "test-password-1";

let key: TestSigningKey;
let otherKey: TestSigningKey;
let fake: FakeCognito;

beforeAll(() => {
	key = createTestSigningKey();
	otherKey = createTestSigningKey("other-key");
});

const useFake = (
	handlers: Parameters<typeof createFakeCognito>[0] = {},
	admin: CognitoAdminClient | null = null,
) => {
	fake = createFakeCognito(handlers);
	setCognitoFlowDepsForTests({
		client: fake.client,
		admin,
		newUid: () => MINTED_UID,
	});
	return fake;
};

beforeEach(() => {
	jar.values.clear();
	jar.sets.length = 0;
	vi.stubEnv("AUTH_BACKEND", "cognito");
	for (const [name, value] of Object.entries(TEST_COGNITO_ENV)) {
		vi.stubEnv(name, value);
	}
	setCognitoJwksSourceForTests(() => testJwks(key));
	vi.spyOn(console, "warn").mockImplementation(() => {});
	useFake();
});

afterEach(() => {
	vi.unstubAllEnvs();
	setCognitoFlowDepsForTests(null);
	setCognitoJwksSourceForTests(null);
	vi.restoreAllMocks();
});

const validAccessToken = (overrides: Record<string, unknown> = {}) =>
	signTestJwt(accessTokenClaims(overrides), key);

const authResult = (accessToken: string = validAccessToken()) => ({
	AuthenticationResult: {
		AccessToken: accessToken,
		IdToken: "id-token-is-never-a-session-credential",
		RefreshToken: testRefreshToken("signin"),
		ExpiresIn: 900,
	},
});

const recoveryCookieValue = (username: string, code: string) => {
	const recorder = createCookieRecorder();
	writeRecoveryCookie(recorder, { username, code });
	return recorder.writes[0].value;
};

const signedIn = () => {
	jar.values.set(AUTH, validAccessToken());
	jar.values.set(REFRESH, testRefreshToken("current"));
};

const lastWrite = (name: string) =>
	[...jar.sets].reverse().find((write) => write.name === name);

const attributesOf = (input: FakeCognitoInput) =>
	Object.fromEntries(
		(input.UserAttributes as { Name: string; Value: string }[]).map(
			(attribute) => [attribute.Name, attribute.Value],
		),
	);

describe("backend guard", () => {
	it.each([
		undefined,
		"",
		"supabase",
		"cognitox",
		"cognito-prod",
	])("every action fails closed with AUTH_BACKEND=%s and touches neither Cognito nor cookies", async (backend) => {
		vi.stubEnv("AUTH_BACKEND", backend);
		signedIn();
		jar.values.set(RECOVERY, recoveryCookieValue(TEST_COGNITO_SUB, "123456"));

		const results = [
			await signInAction({ email: TEST_EMAIL, password: PASSWORD, next: "/" }),
			await signUpAction({ email: TEST_EMAIL, password: PASSWORD }),
			await requestPasswordResetAction({ email: TEST_EMAIL }),
			await updatePasswordAction({ password: PASSWORD }),
			await signOutAction(),
		];

		for (const result of results) {
			expect(result).toEqual({ ok: false, error: GENERIC });
		}
		await expect(getPasswordRecoveryStateAction()).resolves.toEqual({
			ready: false,
		});
		await expect(getSessionEmailAction()).resolves.toEqual({ email: null });
		expect(fake.calls).toEqual([]);
		expect(jar.sets).toEqual([]);
	});
});

describe("signInAction", () => {
	it("writes fresh session cookies after verifying the token, clears the recovery cookie, and sanitises next", async () => {
		const accessToken = validAccessToken();
		useFake({ InitiateAuth: () => authResult(accessToken) });
		jar.values.set(AUTH, "stale.header.signature");
		jar.values.set(RECOVERY, recoveryCookieValue(TEST_COGNITO_SUB, "123456"));

		const result = await signInAction({
			email: TEST_EMAIL,
			password: PASSWORD,
			next: "/invite/invite-123",
		});

		expect(result).toEqual({ ok: true, redirectTo: "/invite/invite-123" });
		expect(jar.values.get(AUTH)).toBe(accessToken);
		expect(jar.values.get(REFRESH)).toBe(testRefreshToken("signin"));
		expect(jar.values.has(RECOVERY)).toBe(false);
		expect(lastWrite(AUTH)?.options).toMatchObject({
			httpOnly: true,
			sameSite: "lax",
			path: "/",
		});
		expect(JSON.stringify(jar.sets)).not.toContain("id-token");
	});

	it.each([
		"https://evil.test",
		"//evil.test",
		"/%2fevil.test",
		"/\\evil.test",
		null,
	])("redirects an unsafe next (%s) to /", async (next) => {
		useFake({ InitiateAuth: () => authResult() });
		await expect(
			signInAction({ email: TEST_EMAIL, password: PASSWORD, next }),
		).resolves.toEqual({ ok: true, redirectTo: "/" });
	});

	it("writes no session cookie when the new access token does not verify", async () => {
		useFake({
			InitiateAuth: () =>
				authResult(signTestJwt(accessTokenClaims(), otherKey)),
		});

		const result = await signInAction({
			email: TEST_EMAIL,
			password: PASSWORD,
		});

		expect(result).toEqual({ ok: false, error: GENERIC });
		expect(jar.sets.filter((write) => write.value !== "")).toEqual([]);
	});

	it("answers an unknown user and a wrong password identically", async () => {
		useFake({
			InitiateAuth: () => {
				throw cognitoError("UserNotFoundException");
			},
		});
		const unknownUser = await signInAction({
			email: TEST_EMAIL,
			password: PASSWORD,
		});
		useFake({
			InitiateAuth: () => {
				throw cognitoError("NotAuthorizedException");
			},
		});
		const wrongPassword = await signInAction({
			email: TEST_EMAIL,
			password: PASSWORD,
		});

		expect(unknownUser).toEqual({
			ok: false,
			error: "Invalid login credentials",
		});
		expect(wrongPassword).toEqual(unknownUser);
		expect(jar.sets).toEqual([]);
	});

	it("rejects malformed input before calling Cognito", async () => {
		for (const input of [
			{ email: "", password: PASSWORD },
			{ email: "not-an-email", password: PASSWORD },
			{ email: TEST_EMAIL, password: "" },
			{ email: TEST_EMAIL, password: "x".repeat(300) },
			null,
		]) {
			await expect(
				signInAction(input as Parameters<typeof signInAction>[0]),
			).resolves.toEqual({ ok: false, error: "Invalid login credentials" });
		}
		expect(fake.calls).toEqual([]);
	});

	it("fails closed when Cognito is not configured", async () => {
		setCognitoFlowDepsForTests(null);
		vi.stubEnv("COGNITO_USER_POOL_ID", "us-east-1_Wrong");
		await expect(
			signInAction({ email: TEST_EMAIL, password: PASSWORD }),
		).resolves.toEqual({ ok: false, error: GENERIC });
		expect(jar.sets).toEqual([]);
	});
});

describe("signUpAction", () => {
	it("ignores a client-supplied uid, forwards invite names and a sanitised next, and writes no cookie", async () => {
		useFake({ SignUp: () => ({ UserConfirmed: false }) });

		const result = await signUpAction({
			email: TEST_EMAIL,
			password: PASSWORD,
			firstName: "Ada",
			lastName: "Lovelace",
			next: "https://evil.test",
			uid: VICTIM_UID,
		} as Parameters<typeof signUpAction>[0]);

		expect(result).toEqual({ ok: true });
		const [{ input }] = fake.calls;
		expect(attributesOf(input)).toEqual({
			email: TEST_EMAIL,
			"custom:uid": MINTED_UID,
			given_name: "Ada",
			family_name: "Lovelace",
			name: "Ada Lovelace",
		});
		expect(input.ClientMetadata).toEqual({ next: "/" });
		expect(jar.sets).toEqual([]);
	});

	it("returns the generic success for an existing account (no resend)", async () => {
		useFake({
			SignUp: () => {
				throw cognitoError("UsernameExistsException");
			},
		});
		await expect(
			signUpAction({ email: TEST_EMAIL, password: PASSWORD }),
		).resolves.toEqual({ ok: true });
		expect(fake.operations()).toEqual(["SignUp"]);
	});

	it("validates email and password length locally", async () => {
		await expect(
			signUpAction({ email: "nope", password: PASSWORD }),
		).resolves.toEqual({
			ok: false,
			error: "Unable to validate email address: invalid format",
		});
		const short = await signUpAction({ email: TEST_EMAIL, password: "short" });
		expect(short.ok).toBe(false);
		expect(fake.calls).toEqual([]);
	});
});

describe("requestPasswordResetAction", () => {
	it("succeeds whatever Cognito answers", async () => {
		useFake({
			ForgotPassword: () => {
				throw cognitoError("UserNotFoundException");
			},
		});
		await expect(
			requestPasswordResetAction({ email: TEST_EMAIL }),
		).resolves.toEqual({
			ok: true,
		});
		expect(fake.operations()).toEqual(["ForgotPassword"]);
	});

	it("rejects a malformed email without calling Cognito", async () => {
		await expect(
			requestPasswordResetAction({ email: "nope" }),
		).resolves.toEqual({
			ok: false,
			error: "Unable to validate email address: invalid format",
		});
		expect(fake.calls).toEqual([]);
	});
});

describe("updatePasswordAction", () => {
	it("completes the reset from the recovery cookie, clears it and signs the user in", async () => {
		const accessToken = validAccessToken();
		useFake({
			ConfirmForgotPassword: () => ({}),
			InitiateAuth: () => authResult(accessToken),
		});
		jar.values.set(RECOVERY, recoveryCookieValue(TEST_COGNITO_SUB, "654321"));

		await expect(updatePasswordAction({ password: PASSWORD })).resolves.toEqual(
			{
				ok: true,
			},
		);

		expect(fake.calls[0]).toMatchObject({
			operation: "ConfirmForgotPassword",
			input: {
				Username: TEST_COGNITO_SUB,
				ConfirmationCode: "654321",
				Password: PASSWORD,
			},
		});
		expect(jar.values.has(RECOVERY)).toBe(false);
		expect(jar.values.get(AUTH)).toBe(accessToken);
	});

	it("clears the recovery cookie when the link code is invalid or expired", async () => {
		useFake({
			ConfirmForgotPassword: () => {
				throw cognitoError("ExpiredCodeException");
			},
		});
		jar.values.set(RECOVERY, recoveryCookieValue(TEST_COGNITO_SUB, "654321"));

		await expect(updatePasswordAction({ password: PASSWORD })).resolves.toEqual(
			{
				ok: false,
				error: "Email link is invalid or has expired",
			},
		);
		expect(jar.values.has(RECOVERY)).toBe(false);
		expect(jar.values.has(AUTH)).toBe(false);
	});

	it("keeps the recovery cookie when only the password was rejected", async () => {
		useFake({
			ConfirmForgotPassword: () => {
				throw cognitoError("InvalidPasswordException");
			},
		});
		jar.values.set(RECOVERY, recoveryCookieValue(TEST_COGNITO_SUB, "654321"));

		const result = await updatePasswordAction({ password: PASSWORD });

		expect(result.ok).toBe(false);
		expect(jar.values.has(RECOVERY)).toBe(true);
	});

	it("without a recovery cookie or a session reports a missing session", async () => {
		await expect(updatePasswordAction({ password: PASSWORD })).resolves.toEqual(
			{
				ok: false,
				error: "Auth session missing!",
			},
		);
		expect(fake.calls).toEqual([]);
	});

	it("signed in without the admin role: not available", async () => {
		signedIn();
		await expect(updatePasswordAction({ password: PASSWORD })).resolves.toEqual(
			{
				ok: false,
				error: "Auth session missing!",
			},
		);
		expect(fake.calls).toEqual([]);
	});

	it("signed in with the admin role: sets the password for the verified username", async () => {
		const adminFake = createFakeCognito({ AdminSetUserPassword: () => ({}) });
		useFake({}, { userPoolId: TEST_USER_POOL_ID, client: adminFake.client });
		signedIn();

		await expect(updatePasswordAction({ password: PASSWORD })).resolves.toEqual(
			{
				ok: true,
			},
		);
		expect(adminFake.calls).toEqual([
			{
				operation: "AdminSetUserPassword",
				input: {
					UserPoolId: TEST_USER_POOL_ID,
					Username: TEST_COGNITO_SUB,
					Password: PASSWORD,
					Permanent: true,
				},
			},
		]);
	});

	it("rejects a short password before anything else", async () => {
		jar.values.set(RECOVERY, recoveryCookieValue(TEST_COGNITO_SUB, "654321"));
		const result = await updatePasswordAction({ password: "short" });
		expect(result.ok).toBe(false);
		expect(fake.calls).toEqual([]);
		expect(jar.values.has(RECOVERY)).toBe(true);
	});
});

describe("signOutAction", () => {
	it("revokes upstream and clears all three cookies", async () => {
		useFake({ GlobalSignOut: () => ({}), RevokeToken: () => ({}) });
		signedIn();
		jar.values.set(RECOVERY, recoveryCookieValue(TEST_COGNITO_SUB, "654321"));

		await expect(signOutAction()).resolves.toEqual({ ok: true });

		expect(fake.operations().sort()).toEqual(["GlobalSignOut", "RevokeToken"]);
		for (const name of [AUTH, REFRESH, RECOVERY]) {
			expect(lastWrite(name)).toMatchObject({
				value: "",
				options: { maxAge: 0 },
			});
			expect(jar.values.has(name)).toBe(false);
		}
	});

	it("still clears the cookies when Cognito fails", async () => {
		useFake({
			GlobalSignOut: () => {
				throw cognitoError("InternalErrorException");
			},
			RevokeToken: () => {
				throw cognitoError("InternalErrorException");
			},
		});
		signedIn();

		await expect(signOutAction()).resolves.toEqual({ ok: true });
		expect(jar.values.has(AUTH)).toBe(false);
		expect(jar.values.has(REFRESH)).toBe(false);
	});
});

describe("getPasswordRecoveryStateAction", () => {
	it("is ready with a well-formed recovery cookie", async () => {
		jar.values.set(RECOVERY, recoveryCookieValue(TEST_COGNITO_SUB, "654321"));
		await expect(getPasswordRecoveryStateAction()).resolves.toEqual({
			ready: true,
		});
	});

	it("is not ready with a forged recovery cookie or when signed out", async () => {
		jar.values.set(RECOVERY, "eyJ1IjoiYWRtaW4iLCJjIjoiMSJ9");
		await expect(getPasswordRecoveryStateAction()).resolves.toEqual({
			ready: false,
		});
	});

	it("signed in: ready only when the admin role is configured", async () => {
		signedIn();
		await expect(getPasswordRecoveryStateAction()).resolves.toEqual({
			ready: false,
		});
		useFake(
			{},
			{ userPoolId: TEST_USER_POOL_ID, client: createFakeCognito().client },
		);
		await expect(getPasswordRecoveryStateAction()).resolves.toEqual({
			ready: true,
		});
	});
});

describe("getSessionEmailAction", () => {
	it("returns the verified email of the session", async () => {
		signedIn();
		await expect(getSessionEmailAction()).resolves.toEqual({
			email: TEST_EMAIL,
		});
	});

	it("returns null for an unverified email or no session", async () => {
		await expect(getSessionEmailAction()).resolves.toEqual({ email: null });
		jar.values.set(AUTH, validAccessToken({ sb_email_verified: false }));
		await expect(getSessionEmailAction()).resolves.toEqual({ email: null });
	});
});
