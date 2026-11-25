/**
 * Optional Cognito admin client (BORD-1112, ADR §3.4 and §11 P1).
 *
 * Admin operations are SigV4-signed, so they need AWS credentials. On Vercel
 * the function's OIDC token is exchanged for a session of
 * COGNITO_ADMIN_ROLE_ARN (`sb12-vercel-cognito-admin`, PR E) through
 * `@vercel/oidc-aws-credentials-provider`, the way packages/storage does. No
 * static keys. Outside Vercel, or without a well-formed role ARN, the admin
 * features are off: `getCognitoAdminClient` returns null and never throws.
 *
 * Used for: unconfirmed-squatter cleanup at sign-up, setting a password for a
 * signed-in user, and (for DATA, §11 P1) signing a removed member out.
 */
import {
	AdminDeleteUserCommand,
	AdminGetUserCommand,
	AdminSetUserPasswordCommand,
	AdminUserGlobalSignOutCommand,
	CognitoIdentityProviderClient,
} from "@aws-sdk/client-cognito-identity-provider";
import type { CognitoClient } from "./client";
import { COGNITO_REGION, type CognitoConfig } from "./config";

type Env = Readonly<Record<string, string | undefined>>;

export interface CognitoAdminClient {
	readonly userPoolId: string;
	readonly client: CognitoClient;
}

const ROLE_ARN_PATTERN =
	/^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/;
const ROLE_SESSION_NAME = "sb12-vercel-cognito-admin";
const ADMIN_REQUEST_TIMEOUT_MS = 5000;

const clients = new Map<string, CognitoAdminClient>();
let injected: { readonly admin: CognitoAdminClient | null } | null = null;

/**
 * Test seam: `null` forces admin off, a client forces it on, no argument
 * restores the real resolution (and forgets cached clients).
 */
export const setCognitoAdminClientForTests = (
	admin?: CognitoAdminClient | null,
): void => {
	injected = admin === undefined ? null : { admin };
	clients.clear();
};

export const getCognitoAdminClient = async (
	config: CognitoConfig,
	env: Env = process.env,
): Promise<CognitoAdminClient | null> => {
	if (injected) {
		return injected.admin;
	}
	const roleArn = env.COGNITO_ADMIN_ROLE_ARN?.trim() ?? "";
	if (env.VERCEL !== "1" || !ROLE_ARN_PATTERN.test(roleArn)) {
		return null;
	}
	const key = `${roleArn}|${config.userPoolId}`;
	const cached = clients.get(key);
	if (cached) {
		return cached;
	}
	// Loaded lazily: nothing of it runs unless admin features are configured.
	const { awsCredentialsProvider } = await import(
		"@vercel/oidc-aws-credentials-provider"
	);
	const admin: CognitoAdminClient = {
		userPoolId: config.userPoolId,
		client: new CognitoIdentityProviderClient({
			region: COGNITO_REGION,
			maxAttempts: 2,
			credentials: awsCredentialsProvider({
				roleArn,
				roleSessionName: ROLE_SESSION_NAME,
				clientConfig: { region: COGNITO_REGION },
			}),
			requestHandler: {
				connectionTimeout: ADMIN_REQUEST_TIMEOUT_MS,
				requestTimeout: ADMIN_REQUEST_TIMEOUT_MS,
			},
		}),
	};
	clients.set(key, admin);
	return admin;
};

/** `UNCONFIRMED`, `CONFIRMED`, ...; null when absent or on any failure. */
export const adminGetUserStatus = async (
	admin: CognitoAdminClient,
	username: string,
): Promise<string | null> => {
	try {
		const output = await admin.client.send(
			new AdminGetUserCommand({
				UserPoolId: admin.userPoolId,
				Username: username,
			}),
		);
		return output.UserStatus ?? null;
	} catch {
		return null;
	}
};

/**
 * Deletes the user only if it is still UNCONFIRMED (re-checked right before
 * the delete; never a confirmed or migrated account). True when deleted.
 */
export const adminDeleteUnconfirmedUser = async (
	admin: CognitoAdminClient,
	username: string,
): Promise<boolean> => {
	if ((await adminGetUserStatus(admin, username)) !== "UNCONFIRMED") {
		return false;
	}
	try {
		await admin.client.send(
			new AdminDeleteUserCommand({
				UserPoolId: admin.userPoolId,
				Username: username,
			}),
		);
		return true;
	} catch {
		return false;
	}
};

/** Revokes every refresh token of the user (email works as the username). */
export const adminGlobalSignOut = async (
	admin: CognitoAdminClient,
	email: string,
): Promise<boolean> => {
	try {
		await admin.client.send(
			new AdminUserGlobalSignOutCommand({
				UserPoolId: admin.userPoolId,
				Username: email,
			}),
		);
		return true;
	} catch {
		return false;
	}
};

/** Sets a permanent password. Cognito errors propagate for the caller to map. */
export const adminSetUserPassword = async (
	admin: CognitoAdminClient,
	username: string,
	password: string,
): Promise<void> => {
	await admin.client.send(
		new AdminSetUserPasswordCommand({
			UserPoolId: admin.userPoolId,
			Username: username,
			Password: password,
			Permanent: true,
		}),
	);
};
