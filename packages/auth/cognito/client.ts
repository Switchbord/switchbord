/**
 * Cognito user-pool API client for the public (unsigned) operations
 * (BORD-1112, ADR §3.3/§3.4): InitiateAuth, GetTokensFromRefreshToken, SignUp,
 * ForgotPassword, ..., authenticated by the app client secret, not by AWS
 * credentials. Admin operations use a separate, role-backed client (PR B1).
 */
import { createHmac } from "node:crypto";
import {
	CognitoIdentityProviderClient,
	type CognitoIdentityProviderClientConfig,
} from "@aws-sdk/client-cognito-identity-provider";
import { resolveAuthRequestTimeoutMs } from "../backend";
import type { CognitoConfig } from "./config";

/** The part of the SDK client the session layer uses (easy to fake). */
export type CognitoClient = Pick<CognitoIdentityProviderClient, "send">;

/** One retry at most: the whole call is also bounded by a deadline. */
export const COGNITO_CLIENT_MAX_ATTEMPTS = 2;

/**
 * Public operations are unsigned (`smithy.api#noAuth`), so the SDK never asks
 * for credentials. This provider makes any signed call on this client fail
 * instead of silently picking up ambient AWS credentials.
 */
const noAwsCredentials = async (): Promise<never> => {
	throw new Error(
		"The Cognito public client has no AWS credentials; use the admin client for admin operations",
	);
};

export interface CreateCognitoClientOptions {
	/** Per-attempt connect/request timeout; defaults to AUTH_PROXY_GETUSER_TIMEOUT_MS rules. */
	readonly timeoutMs?: number;
	/** Test seam: an in-memory request handler instead of HTTPS. */
	readonly requestHandler?: CognitoIdentityProviderClientConfig["requestHandler"];
}

export const createCognitoClient = (
	config: CognitoConfig,
	options: CreateCognitoClientOptions = {},
): CognitoIdentityProviderClient => {
	const timeoutMs = options.timeoutMs ?? resolveAuthRequestTimeoutMs();
	return new CognitoIdentityProviderClient({
		region: config.region,
		maxAttempts: COGNITO_CLIENT_MAX_ATTEMPTS,
		credentials: noAwsCredentials,
		requestHandler: options.requestHandler ?? {
			connectionTimeout: timeoutMs,
			requestTimeout: timeoutMs,
		},
	});
};

const clients = new Map<string, CognitoClient>();
let injectedClient: CognitoClient | null = null;

/** One client per pool/app client/timeout, reused across requests. */
export const getCognitoClient = (config: CognitoConfig): CognitoClient => {
	if (injectedClient) {
		return injectedClient;
	}
	const timeoutMs = resolveAuthRequestTimeoutMs();
	const key = `${config.userPoolId}|${config.clientId}|${timeoutMs}`;
	let client = clients.get(key);
	if (!client) {
		client = createCognitoClient(config, { timeoutMs });
		clients.set(key, client);
	}
	return client;
};

/** Test seam: route every `getCognitoClient()` call to a fake (null restores). */
export const setCognitoClientForTests = (
	client: CognitoClient | null,
): void => {
	injectedClient = client;
};

/** `SECRET_HASH` = base64(HMAC-SHA256(client secret, username + client id)). */
export const computeSecretHash = (
	username: string,
	config: Pick<CognitoConfig, "clientId" | "clientSecret">,
): string =>
	createHmac("sha256", config.clientSecret)
		.update(`${username}${config.clientId}`)
		.digest("base64");
