/**
 * BORD-1112 (ADR §3.4, task spec B1): server-side Cognito flows against a fake
 * Cognito. Access tokens are signed by a local RSA key and verified against an
 * injected JWKS, so "verified before use" is the real verifier.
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
import type { CognitoAdminClient } from "./admin";
import { computeSecretHash } from "./client";
import {
	cognitoError,
	createFakeCognito,
	type FakeCognito,
	type FakeCognitoInput,
} from "./fake-cognito";
import {
	type CognitoFlowDeps,
	completePasswordReset,
	confirmSignUp,
	createCognitoFlowDeps,
	requestPasswordReset,
	setCognitoFlowDepsForTests,
	setPasswordForSignedInUser,
	signInWithPassword,
	signOutEverywhere,
	signUp,
} from "./flows";
import {
	accessTokenClaims,
	createTestSigningKey,
	idTokenClaims,
	signTestJwt,
	TEST_CLIENT_ID,
	TEST_CLIENT_SECRET,
	TEST_COGNITO_CONFIG,
	TEST_COGNITO_ENV,
	TEST_COGNITO_SUB,
	TEST_EMAIL,
	TEST_UID,
	TEST_USER_POOL_ID,
	type TestSigningKey,
	testJwks,
	testRefreshToken,
} from "./test-fixtures";
import {
	setCognitoJwksSourceForTests,
	verifyCognitoAccessToken,
} from "./verify";

const MINTED_UID = "5b0b5d2c-8f0e-4a43-9a43-2f6b8c1d9e10";
const SECOND_UID = "7c1d6e3f-9a0b-4c54-8b54-3a7c9d2e0f21";
const VICTIM_UID = "11111111-2222-4333-8444-555555555555";
const PASSWORD = "test-password-1";
const CODE = "123456";

let key: TestSigningKey;
let otherKey: TestSigningKey;

beforeAll(() => {
	key = createTestSigningKey();
	otherKey = createTestSigningKey("other-key");
});

beforeEach(() => {
	setCognitoJwksSourceForTests(() => testJwks(key));
	vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
	setCognitoJwksSourceForTests(null);
	vi.restoreAllMocks();
});

const makeDeps = (
	fake: FakeCognito,
	overrides: Partial<CognitoFlowDeps> = {},
): CognitoFlowDeps => ({
	config: TEST_COGNITO_CONFIG,
	client: fake.client,
	admin: null,
	verifyAccessToken: verifyCognitoAccessToken,
	newUid: () => MINTED_UID,
	timeoutMs: 1000,
	...overrides,
});

const makeAdmin = (fake: FakeCognito): CognitoAdminClient => ({
	userPoolId: TEST_USER_POOL_ID,
	client: fake.client,
});

const validAccessToken = () => signTestJwt(accessTokenClaims(), key);

const authResult = (accessToken: string = validAccessToken()) => ({
	AuthenticationResult: {
		AccessToken: accessToken,
		IdToken: "id-token-is-never-a-session-credential",
		RefreshToken: testRefreshToken("signin"),
		ExpiresIn: 900,
		TokenType: "Bearer",
	},
});

const attributesOf = (input: FakeCognitoInput) =>
	Object.fromEntries(
		(input.UserAttributes as { Name: string; Value: string }[]).map(
			(attribute) => [attribute.Name, attribute.Value],
		),
	);

describe("signInWithPassword", () => {
	it("uses USER_PASSWORD_AUTH with the normalised email and its SECRET_HASH, and drops the ID token", async () => {
		const accessToken = validAccessToken();
		const fake = createFakeCognito({
			InitiateAuth: () => authResult(accessToken),
		});

		const result = await signInWithPassword(makeDeps(fake), {
			email: "  Operator@Example.TEST ",
			password: PASSWORD,
		});

		expect(fake.calls).toEqual([
			{
				operation: "InitiateAuth",
				input: {
					AuthFlow: "USER_PASSWORD_AUTH",
					ClientId: TEST_CLIENT_ID,
					AuthParameters: {
						USERNAME: TEST_EMAIL,
						PASSWORD,
						SECRET_HASH: computeSecretHash(TEST_EMAIL, TEST_COGNITO_CONFIG),
					},
				},
			},
		]);
		expect(result).toEqual({
			ok: true,
			identity: expect.objectContaining({
				uid: TEST_UID,
				sub: TEST_COGNITO_SUB,
			}),
			tokens: { accessToken, refreshToken: testRefreshToken("signin") },
		});
		expect(JSON.stringify(result)).not.toContain("id-token");
	});

	it.each([
		[
			"signed by an unknown key",
			() => signTestJwt(accessTokenClaims(), otherKey),
		],
		["an ID token", () => signTestJwt(idTokenClaims(), key)],
		[
			"missing the uid claim",
			() => signTestJwt(accessTokenClaims({ uid: undefined }), key),
		],
		[
			"for another app client",
			() => signTestJwt(accessTokenClaims({ client_id: "otherclient" }), key),
		],
	])("fails closed when the new access token is %s", async (_label, token) => {
		const fake = createFakeCognito({ InitiateAuth: () => authResult(token()) });

		const result = await signInWithPassword(makeDeps(fake), {
			email: TEST_EMAIL,
			password: PASSWORD,
		});

		expect(result).toEqual({ ok: false, error: "unexpected" });
	});

	it("gives identical results for an unknown user and a wrong password", async () => {
		const unknownUser = createFakeCognito({
			InitiateAuth: () => {
				throw cognitoError("UserNotFoundException", "User does not exist.");
			},
		});
		const wrongPassword = createFakeCognito({
			InitiateAuth: () => {
				throw cognitoError(
					"NotAuthorizedException",
					"Incorrect username or password.",
				);
			},
		});
		const migrationRejected = createFakeCognito({
			InitiateAuth: () => {
				throw cognitoError(
					"UserLambdaValidationException",
					"UserMigration failed",
				);
			},
		});

		const results = await Promise.all(
			[unknownUser, wrongPassword, migrationRejected].map((fake) =>
				signInWithPassword(makeDeps(fake), {
					email: TEST_EMAIL,
					password: PASSWORD,
				}),
			),
		);

		expect(results[0]).toEqual({ ok: false, error: "invalid_credentials" });
		expect(results[1]).toEqual(results[0]);
		expect(results[2]).toEqual(results[0]);
	});

	it("maps an unconfirmed account and throttling", async () => {
		const unconfirmed = createFakeCognito({
			InitiateAuth: () => {
				throw cognitoError("UserNotConfirmedException");
			},
		});
		const throttled = createFakeCognito({
			InitiateAuth: () => {
				throw cognitoError("TooManyRequestsException");
			},
		});
		await expect(
			signInWithPassword(makeDeps(unconfirmed), {
				email: TEST_EMAIL,
				password: PASSWORD,
			}),
		).resolves.toEqual({ ok: false, error: "email_not_confirmed" });
		await expect(
			signInWithPassword(makeDeps(throttled), {
				email: TEST_EMAIL,
				password: PASSWORD,
			}),
		).resolves.toEqual({ ok: false, error: "over_request_rate_limit" });
	});

	it("fails generically on an auth challenge (no tokens issued)", async () => {
		const fake = createFakeCognito({
			InitiateAuth: () => ({
				ChallengeName: "NEW_PASSWORD_REQUIRED",
				Session: "s",
			}),
		});
		await expect(
			signInWithPassword(makeDeps(fake), {
				email: TEST_EMAIL,
				password: PASSWORD,
			}),
		).resolves.toEqual({ ok: false, error: "unexpected" });
	});

	it("gives up at the deadline and aborts the request", async () => {
		let aborted = false;
		const fake = createFakeCognito();
		const client = {
			send: (_command: unknown, options?: { abortSignal?: AbortSignal }) =>
				new Promise((_resolve, reject) => {
					options?.abortSignal?.addEventListener("abort", () => {
						aborted = true;
						reject(cognitoError("AbortError"));
					});
				}),
		} as unknown as CognitoFlowDeps["client"];

		const result = await signInWithPassword(
			makeDeps(fake, { client, timeoutMs: 20 }),
			{ email: TEST_EMAIL, password: PASSWORD },
		);

		expect(result).toEqual({ ok: false, error: "unexpected" });
		expect(aborted).toBe(true);
	});

	it("logs the error class only (no email, password or Cognito message)", async () => {
		const fake = createFakeCognito({
			InitiateAuth: () => {
				throw cognitoError("InternalErrorException");
			},
		});
		await signInWithPassword(makeDeps(fake), {
			email: TEST_EMAIL,
			password: PASSWORD,
		});

		const logged = vi.mocked(console.warn).mock.calls.flat().join(" ");
		expect(logged).toContain("InternalErrorException");
		expect(logged).not.toMatch(/example\.test|test-password|upstream detail/);
	});
});

describe("signUp", () => {
	it("mints custom:uid on the server and ignores any client-supplied uid", async () => {
		const fake = createFakeCognito({
			SignUp: () => ({ UserConfirmed: false }),
		});

		const result = await signUp(makeDeps(fake), {
			email: "Operator@Example.test",
			password: PASSWORD,
			uid: VICTIM_UID,
			"custom:uid": VICTIM_UID,
		} as Parameters<typeof signUp>[1]);

		expect(result).toEqual({ ok: true });
		expect(fake.operations()).toEqual(["SignUp"]);
		const [{ input }] = fake.calls;
		expect(input).toMatchObject({
			ClientId: TEST_CLIENT_ID,
			SecretHash: computeSecretHash(TEST_EMAIL, TEST_COGNITO_CONFIG),
			Username: TEST_EMAIL,
			Password: PASSWORD,
			ClientMetadata: { next: "/" },
		});
		expect(attributesOf(input)).toEqual({
			email: TEST_EMAIL,
			"custom:uid": MINTED_UID,
		});
		expect(JSON.stringify(input)).not.toContain(VICTIM_UID);
	});

	it("mints a fresh random UUID per sign-up by default", async () => {
		const fake = createFakeCognito({
			SignUp: () => ({ UserConfirmed: false }),
		});
		setCognitoFlowDepsForTests({ client: fake.client, admin: null });
		const deps = await createCognitoFlowDeps(TEST_COGNITO_ENV);
		setCognitoFlowDepsForTests(null);

		await signUp(deps, { email: TEST_EMAIL, password: PASSWORD });
		await signUp(deps, { email: TEST_EMAIL, password: PASSWORD });

		const [first, second] = fake.calls.map(
			(call) => attributesOf(call.input)["custom:uid"],
		);
		expect(first).toMatch(
			/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
		);
		expect(second).not.toBe(first);
	});

	it("sets given_name, family_name and name when names are provided (invite sign-up)", async () => {
		const fake = createFakeCognito({
			SignUp: () => ({ UserConfirmed: false }),
		});

		await signUp(makeDeps(fake), {
			email: TEST_EMAIL,
			password: PASSWORD,
			firstName: " Ada ",
			lastName: "Lovelace",
			next: "/invite/invite-123",
		});

		expect(attributesOf(fake.calls[0].input)).toEqual({
			email: TEST_EMAIL,
			"custom:uid": MINTED_UID,
			given_name: "Ada",
			family_name: "Lovelace",
			name: "Ada Lovelace",
		});
		expect(fake.calls[0].input.ClientMetadata).toEqual({
			next: "/invite/invite-123",
		});
	});

	it.each([
		["https://evil.test/phish", "/"],
		["//evil.test", "/"],
		["/\\evil.test", "/"],
		["/%2fevil.test", "/"],
		["/invite/%2e%2e/admin", "/"],
		["javascript:alert(1)", "/"],
		[undefined, "/"],
		["/inbox?tab=open", "/inbox?tab=open"],
	])("sanitises ClientMetadata.next %s → %s", async (next, expected) => {
		const fake = createFakeCognito({
			SignUp: () => ({ UserConfirmed: false }),
		});
		await signUp(makeDeps(fake), {
			email: TEST_EMAIL,
			password: PASSWORD,
			next,
		});
		expect(fake.calls[0].input.ClientMetadata).toEqual({ next: expected });
	});

	it.each([
		"UsernameExistsException",
		"UserLambdaValidationException",
	])("turns %s into the generic success without resending a code", async (name) => {
		const fake = createFakeCognito({
			SignUp: () => {
				throw cognitoError(name);
			},
		});

		const result = await signUp(makeDeps(fake), {
			email: TEST_EMAIL,
			password: PASSWORD,
		});

		expect(result).toEqual({ ok: true });
		expect(fake.operations()).toEqual(["SignUp"]);
	});

	it("deletes an UNCONFIRMED squatter and retries once when the admin role is configured", async () => {
		let uids = 0;
		const fake = createFakeCognito({
			SignUp: (_input, call) => {
				if (call === 1) throw cognitoError("UsernameExistsException");
				return { UserConfirmed: false };
			},
		});
		const adminFake = createFakeCognito({
			AdminGetUser: () => ({ UserStatus: "UNCONFIRMED" }),
			AdminDeleteUser: () => ({}),
		});

		const result = await signUp(
			makeDeps(fake, {
				admin: makeAdmin(adminFake),
				newUid: () => (uids++ === 0 ? MINTED_UID : SECOND_UID),
			}),
			{ email: TEST_EMAIL, password: PASSWORD },
		);

		expect(result).toEqual({ ok: true });
		expect(fake.operations()).toEqual(["SignUp", "SignUp"]);
		expect(adminFake.operations()).toEqual([
			"AdminGetUser",
			"AdminGetUser",
			"AdminDeleteUser",
		]);
		expect(adminFake.calls.at(-1)?.input).toEqual({
			UserPoolId: TEST_USER_POOL_ID,
			Username: TEST_EMAIL,
		});
		expect(attributesOf(fake.calls[1].input)["custom:uid"]).toBe(SECOND_UID);
	});

	it("retries at most once", async () => {
		const fake = createFakeCognito({
			SignUp: () => {
				throw cognitoError("UsernameExistsException");
			},
		});
		const adminFake = createFakeCognito({
			AdminGetUser: () => ({ UserStatus: "UNCONFIRMED" }),
			AdminDeleteUser: () => ({}),
		});

		const result = await signUp(
			makeDeps(fake, { admin: makeAdmin(adminFake) }),
			{
				email: TEST_EMAIL,
				password: PASSWORD,
			},
		);

		expect(result).toEqual({ ok: true });
		expect(fake.operations()).toEqual(["SignUp", "SignUp"]);
		expect(
			adminFake.operations().filter((op) => op === "AdminDeleteUser"),
		).toHaveLength(1);
	});

	it.each([
		"CONFIRMED",
		"RESET_REQUIRED",
		"FORCE_CHANGE_PASSWORD",
	])("never deletes an existing %s user", async (status) => {
		const fake = createFakeCognito({
			SignUp: () => {
				throw cognitoError("UsernameExistsException");
			},
		});
		const adminFake = createFakeCognito({
			AdminGetUser: () => ({ UserStatus: status }),
			AdminDeleteUser: () => ({}),
		});

		const result = await signUp(
			makeDeps(fake, { admin: makeAdmin(adminFake) }),
			{
				email: TEST_EMAIL,
				password: PASSWORD,
			},
		);

		expect(result).toEqual({ ok: true });
		expect(fake.operations()).toEqual(["SignUp"]);
		expect(adminFake.operations()).toEqual(["AdminGetUser"]);
	});

	it("maps a rejected password and throttling", async () => {
		const weak = createFakeCognito({
			SignUp: () => {
				throw cognitoError("InvalidPasswordException");
			},
		});
		const throttled = createFakeCognito({
			SignUp: () => {
				throw cognitoError("LimitExceededException");
			},
		});
		await expect(
			signUp(makeDeps(weak), { email: TEST_EMAIL, password: PASSWORD }),
		).resolves.toEqual({ ok: false, error: "weak_password" });
		await expect(
			signUp(makeDeps(throttled), { email: TEST_EMAIL, password: PASSWORD }),
		).resolves.toEqual({ ok: false, error: "over_request_rate_limit" });
	});
});

describe("confirmSignUp", () => {
	it("confirms with the Cognito username and its SECRET_HASH", async () => {
		const fake = createFakeCognito({ ConfirmSignUp: () => ({}) });

		await expect(
			confirmSignUp(makeDeps(fake), { username: TEST_COGNITO_SUB, code: CODE }),
		).resolves.toEqual({ ok: true });
		expect(fake.calls).toEqual([
			{
				operation: "ConfirmSignUp",
				input: {
					ClientId: TEST_CLIENT_ID,
					SecretHash: computeSecretHash(TEST_COGNITO_SUB, TEST_COGNITO_CONFIG),
					Username: TEST_COGNITO_SUB,
					ConfirmationCode: CODE,
				},
			},
		]);
	});

	it.each([
		"CodeMismatchException",
		"ExpiredCodeException",
		"NotAuthorizedException",
	])("reports %s as an invalid or expired link", async (name) => {
		const fake = createFakeCognito({
			ConfirmSignUp: () => {
				throw cognitoError(name);
			},
		});
		await expect(
			confirmSignUp(makeDeps(fake), { username: TEST_COGNITO_SUB, code: CODE }),
		).resolves.toEqual({ ok: false, error: "link_invalid" });
	});
});

describe("requestPasswordReset", () => {
	it("sends ForgotPassword for the normalised email", async () => {
		const fake = createFakeCognito({ ForgotPassword: () => ({}) });

		await expect(
			requestPasswordReset(makeDeps(fake), { email: " OPERATOR@example.test" }),
		).resolves.toEqual({ ok: true });
		expect(fake.calls).toEqual([
			{
				operation: "ForgotPassword",
				input: {
					ClientId: TEST_CLIENT_ID,
					SecretHash: computeSecretHash(TEST_EMAIL, TEST_COGNITO_CONFIG),
					Username: TEST_EMAIL,
				},
			},
		]);
	});

	it.each([
		"UserNotFoundException",
		"LimitExceededException",
		"InvalidParameterException",
		"InternalErrorException",
	])("always succeeds (no enumeration), even on %s", async (name) => {
		const fake = createFakeCognito({
			ForgotPassword: () => {
				throw cognitoError(name);
			},
		});
		await expect(
			requestPasswordReset(makeDeps(fake), { email: TEST_EMAIL }),
		).resolves.toEqual({ ok: true });
	});
});

describe("completePasswordReset", () => {
	it("confirms the new password, then signs in with the Cognito username", async () => {
		const accessToken = validAccessToken();
		const fake = createFakeCognito({
			ConfirmForgotPassword: () => ({}),
			InitiateAuth: () => authResult(accessToken),
		});

		const result = await completePasswordReset(makeDeps(fake), {
			username: TEST_COGNITO_SUB,
			code: CODE,
			password: PASSWORD,
		});

		expect(fake.calls).toEqual([
			{
				operation: "ConfirmForgotPassword",
				input: {
					ClientId: TEST_CLIENT_ID,
					SecretHash: computeSecretHash(TEST_COGNITO_SUB, TEST_COGNITO_CONFIG),
					Username: TEST_COGNITO_SUB,
					ConfirmationCode: CODE,
					Password: PASSWORD,
				},
			},
			{
				operation: "InitiateAuth",
				input: {
					AuthFlow: "USER_PASSWORD_AUTH",
					ClientId: TEST_CLIENT_ID,
					AuthParameters: {
						USERNAME: TEST_COGNITO_SUB,
						PASSWORD,
						SECRET_HASH: computeSecretHash(
							TEST_COGNITO_SUB,
							TEST_COGNITO_CONFIG,
						),
					},
				},
			},
		]);
		expect(result).toEqual({
			ok: true,
			session: {
				identity: expect.objectContaining({ uid: TEST_UID }),
				tokens: { accessToken, refreshToken: testRefreshToken("signin") },
			},
		});
	});

	it.each([
		["CodeMismatchException", "link_invalid"],
		["ExpiredCodeException", "link_invalid"],
		["InvalidPasswordException", "weak_password"],
		["LimitExceededException", "over_request_rate_limit"],
	])("stops on %s (%s) without signing in", async (name, expected) => {
		const fake = createFakeCognito({
			ConfirmForgotPassword: () => {
				throw cognitoError(name);
			},
		});
		await expect(
			completePasswordReset(makeDeps(fake), {
				username: TEST_COGNITO_SUB,
				code: CODE,
				password: PASSWORD,
			}),
		).resolves.toEqual({ ok: false, error: expected });
		expect(fake.operations()).toEqual(["ConfirmForgotPassword"]);
	});

	it("reports success without a session when the follow-up sign-in fails or is unverifiable", async () => {
		for (const initiate of [
			() => {
				throw cognitoError("InternalErrorException");
			},
			() => authResult(signTestJwt(accessTokenClaims(), otherKey)),
		]) {
			const fake = createFakeCognito({
				ConfirmForgotPassword: () => ({}),
				InitiateAuth: initiate,
			});
			await expect(
				completePasswordReset(makeDeps(fake), {
					username: TEST_COGNITO_SUB,
					code: CODE,
					password: PASSWORD,
				}),
			).resolves.toEqual({ ok: true, session: null });
		}
	});
});

describe("setPasswordForSignedInUser", () => {
	it("is unavailable without the admin role (no Cognito call)", async () => {
		const fake = createFakeCognito();
		await expect(
			setPasswordForSignedInUser(makeDeps(fake), {
				username: TEST_COGNITO_SUB,
				password: PASSWORD,
			}),
		).resolves.toEqual({ ok: false, error: "session_missing" });
		expect(fake.calls).toEqual([]);
	});

	it("sets a permanent password through the admin role", async () => {
		const fake = createFakeCognito();
		const adminFake = createFakeCognito({ AdminSetUserPassword: () => ({}) });

		await expect(
			setPasswordForSignedInUser(
				makeDeps(fake, { admin: makeAdmin(adminFake) }),
				{
					username: TEST_COGNITO_SUB,
					password: PASSWORD,
				},
			),
		).resolves.toEqual({ ok: true });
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

	it("maps a rejected password", async () => {
		const adminFake = createFakeCognito({
			AdminSetUserPassword: () => {
				throw cognitoError("InvalidPasswordException");
			},
		});
		await expect(
			setPasswordForSignedInUser(
				makeDeps(createFakeCognito(), { admin: makeAdmin(adminFake) }),
				{ username: TEST_COGNITO_SUB, password: PASSWORD },
			),
		).resolves.toEqual({ ok: false, error: "weak_password" });
	});
});

describe("signOutEverywhere", () => {
	it("calls GlobalSignOut and RevokeToken", async () => {
		const accessToken = validAccessToken();
		const fake = createFakeCognito({
			GlobalSignOut: () => ({}),
			RevokeToken: () => ({}),
		});

		await signOutEverywhere(makeDeps(fake), {
			accessToken,
			refreshToken: testRefreshToken("current"),
		});

		expect(fake.calls).toEqual(
			expect.arrayContaining([
				{ operation: "GlobalSignOut", input: { AccessToken: accessToken } },
				{
					operation: "RevokeToken",
					input: {
						Token: testRefreshToken("current"),
						ClientId: TEST_CLIENT_ID,
						ClientSecret: TEST_CLIENT_SECRET,
					},
				},
			]),
		);
		expect(fake.calls).toHaveLength(2);
	});

	it("is best-effort: Cognito failures never throw", async () => {
		const fake = createFakeCognito({
			GlobalSignOut: () => {
				throw cognitoError("NotAuthorizedException");
			},
			RevokeToken: () => {
				throw cognitoError("InternalErrorException");
			},
		});
		await expect(
			signOutEverywhere(makeDeps(fake), {
				accessToken: validAccessToken(),
				refreshToken: testRefreshToken(),
			}),
		).resolves.toBeUndefined();
	});

	it("skips the calls it has no token for", async () => {
		const fake = createFakeCognito();
		await signOutEverywhere(makeDeps(fake), {
			accessToken: null,
			refreshToken: null,
		});
		expect(fake.calls).toEqual([]);
	});
});
