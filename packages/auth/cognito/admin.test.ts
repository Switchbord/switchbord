/**
 * BORD-1112 (task spec B1 item 5): the optional admin client. It exists only
 * on Vercel with a well-formed COGNITO_ADMIN_ROLE_ARN; otherwise admin features
 * are off and nothing throws.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const { providerFactory } = vi.hoisted(() => ({
	providerFactory: vi.fn((_init: unknown) => async () => ({
		accessKeyId: "test-access-key-id",
		secretAccessKey: "test-secret-access-key",
		sessionToken: "test-session-token",
	})),
}));

vi.mock("@vercel/oidc-aws-credentials-provider", () => ({
	awsCredentialsProvider: providerFactory,
}));

import {
	adminDeleteUnconfirmedUser,
	adminGetUserStatus,
	adminGlobalSignOut,
	adminSetUserPassword,
	type CognitoAdminClient,
	getCognitoAdminClient,
	setCognitoAdminClientForTests,
} from "./admin";
import {
	cognitoError,
	createFakeCognito,
	type FakeCognitoHandler,
	type FakeCognitoOperation,
} from "./fake-cognito";
import {
	TEST_COGNITO_CONFIG,
	TEST_COGNITO_SUB,
	TEST_EMAIL,
	TEST_USER_POOL_ID,
} from "./test-fixtures";

const ROLE_ARN = "arn:aws:iam::123456789012:role/sb12-vercel-cognito-admin";

afterEach(() => {
	setCognitoAdminClientForTests();
	providerFactory.mockClear();
});

const adminWith = (
	handlers: Partial<Record<FakeCognitoOperation, FakeCognitoHandler>>,
) => {
	const fake = createFakeCognito(handlers);
	const admin: CognitoAdminClient = {
		userPoolId: TEST_USER_POOL_ID,
		client: fake.client,
	};
	return { fake, admin };
};

describe("getCognitoAdminClient", () => {
	it.each([
		["no role", {}],
		["a role outside Vercel", { COGNITO_ADMIN_ROLE_ARN: ROLE_ARN }],
		["a malformed role", { COGNITO_ADMIN_ROLE_ARN: "not-an-arn", VERCEL: "1" }],
		[
			"an IAM user instead of a role",
			{
				COGNITO_ADMIN_ROLE_ARN: "arn:aws:iam::123456789012:user/x",
				VERCEL: "1",
			},
		],
	])("is off (null, no throw) with %s", async (_label, env) => {
		await expect(
			getCognitoAdminClient(TEST_COGNITO_CONFIG, env),
		).resolves.toBeNull();
		expect(providerFactory).not.toHaveBeenCalled();
	});

	it("assumes the configured role through Vercel OIDC, in eu-south-1, once per role and pool", async () => {
		const env = { COGNITO_ADMIN_ROLE_ARN: ` ${ROLE_ARN} `, VERCEL: "1" };

		const admin = await getCognitoAdminClient(TEST_COGNITO_CONFIG, env);
		const again = await getCognitoAdminClient(TEST_COGNITO_CONFIG, env);

		expect(admin?.userPoolId).toBe(TEST_USER_POOL_ID);
		expect(again).toBe(admin);
		expect(providerFactory).toHaveBeenCalledTimes(1);
		expect(providerFactory).toHaveBeenCalledWith({
			roleArn: ROLE_ARN,
			roleSessionName: "sb12-vercel-cognito-admin",
			clientConfig: { region: "eu-south-1" },
		});
	});

	it("honours the test seam", async () => {
		const { admin } = adminWith({});
		setCognitoAdminClientForTests(admin);
		await expect(getCognitoAdminClient(TEST_COGNITO_CONFIG, {})).resolves.toBe(
			admin,
		);
		setCognitoAdminClientForTests(null);
		await expect(
			getCognitoAdminClient(TEST_COGNITO_CONFIG, {
				COGNITO_ADMIN_ROLE_ARN: ROLE_ARN,
				VERCEL: "1",
			}),
		).resolves.toBeNull();
	});
});

describe("adminGetUserStatus", () => {
	it("returns the user's status", async () => {
		const { fake, admin } = adminWith({
			AdminGetUser: () => ({
				Username: TEST_COGNITO_SUB,
				UserStatus: "UNCONFIRMED",
			}),
		});
		await expect(adminGetUserStatus(admin, TEST_EMAIL)).resolves.toBe(
			"UNCONFIRMED",
		);
		expect(fake.calls).toEqual([
			{
				operation: "AdminGetUser",
				input: { UserPoolId: TEST_USER_POOL_ID, Username: TEST_EMAIL },
			},
		]);
	});

	it.each([
		"UserNotFoundException",
		"AccessDeniedException",
		"TimeoutError",
	])("returns null on %s", async (name) => {
		const { admin } = adminWith({
			AdminGetUser: () => {
				throw cognitoError(name);
			},
		});
		await expect(adminGetUserStatus(admin, TEST_EMAIL)).resolves.toBeNull();
	});
});

describe("adminDeleteUnconfirmedUser", () => {
	it("re-checks the status and deletes only an UNCONFIRMED user", async () => {
		const { fake, admin } = adminWith({
			AdminGetUser: () => ({ UserStatus: "UNCONFIRMED" }),
			AdminDeleteUser: () => ({}),
		});
		await expect(adminDeleteUnconfirmedUser(admin, TEST_EMAIL)).resolves.toBe(
			true,
		);
		expect(fake.calls).toEqual([
			{
				operation: "AdminGetUser",
				input: { UserPoolId: TEST_USER_POOL_ID, Username: TEST_EMAIL },
			},
			{
				operation: "AdminDeleteUser",
				input: { UserPoolId: TEST_USER_POOL_ID, Username: TEST_EMAIL },
			},
		]);
	});

	it.each([
		"CONFIRMED",
		"RESET_REQUIRED",
		"FORCE_CHANGE_PASSWORD",
		undefined,
	])("never deletes a %s user", async (status) => {
		const { fake, admin } = adminWith({
			AdminGetUser: () => ({ UserStatus: status }),
			AdminDeleteUser: () => ({}),
		});
		await expect(adminDeleteUnconfirmedUser(admin, TEST_EMAIL)).resolves.toBe(
			false,
		);
		expect(fake.operations()).toEqual(["AdminGetUser"]);
	});

	it("reports false when the delete fails", async () => {
		const { admin } = adminWith({
			AdminGetUser: () => ({ UserStatus: "UNCONFIRMED" }),
			AdminDeleteUser: () => {
				throw cognitoError("AccessDeniedException");
			},
		});
		await expect(adminDeleteUnconfirmedUser(admin, TEST_EMAIL)).resolves.toBe(
			false,
		);
	});
});

describe("adminGlobalSignOut", () => {
	it("signs the user out of every device by email", async () => {
		const { fake, admin } = adminWith({ AdminUserGlobalSignOut: () => ({}) });
		await expect(adminGlobalSignOut(admin, TEST_EMAIL)).resolves.toBe(true);
		expect(fake.calls).toEqual([
			{
				operation: "AdminUserGlobalSignOut",
				input: { UserPoolId: TEST_USER_POOL_ID, Username: TEST_EMAIL },
			},
		]);
	});

	it("reports false instead of throwing", async () => {
		const { admin } = adminWith({
			AdminUserGlobalSignOut: () => {
				throw cognitoError("UserNotFoundException");
			},
		});
		await expect(adminGlobalSignOut(admin, TEST_EMAIL)).resolves.toBe(false);
	});
});

describe("adminSetUserPassword", () => {
	it("sets a permanent password", async () => {
		const { fake, admin } = adminWith({ AdminSetUserPassword: () => ({}) });
		await adminSetUserPassword(admin, TEST_COGNITO_SUB, "test-password-2");
		expect(fake.calls).toEqual([
			{
				operation: "AdminSetUserPassword",
				input: {
					UserPoolId: TEST_USER_POOL_ID,
					Username: TEST_COGNITO_SUB,
					Password: "test-password-2",
					Permanent: true,
				},
			},
		]);
	});

	it("lets Cognito errors through for the caller to map", async () => {
		const { admin } = adminWith({
			AdminSetUserPassword: () => {
				throw cognitoError("InvalidPasswordException");
			},
		});
		await expect(
			adminSetUserPassword(admin, TEST_COGNITO_SUB, "short"),
		).rejects.toMatchObject({ name: "InvalidPasswordException" });
	});
});
