/**
 * Token refresh through `GetTokensFromRefreshToken` (BORD-1112, ADR §3.3).
 *
 * Confidential app client: the call carries `ClientSecret` directly (no
 * SECRET_HASH, no username). The whole call, retries included, is bounded by
 * the AUTH_PROXY_GETUSER_TIMEOUT_MS rules. Outcomes:
 * - `refreshed`: a new access token (and a refresh token only if rotated);
 * - `revoked`: Cognito refused the refresh token (revoked, expired, user gone);
 *   the caller clears the cookies;
 * - `unavailable`: timeout or any other failure; the caller keeps the cookies
 *   and treats this request as signed out.
 */
import { GetTokensFromRefreshTokenCommand } from "@aws-sdk/client-cognito-identity-provider";
import { resolveAuthRequestTimeoutMs } from "../backend";
import { type CognitoClient, getCognitoClient } from "./client";
import type { CognitoConfig } from "./config";

export type CognitoRefreshResult =
	| {
			readonly kind: "refreshed";
			readonly accessToken: string;
			/** Only when the app client rotates refresh tokens. */
			readonly refreshToken: string | null;
			readonly expiresIn: number | null;
	  }
	| { readonly kind: "revoked" }
	| { readonly kind: "unavailable"; readonly reason: "timeout" | "error" };

export interface RefreshCognitoTokensOptions {
	readonly client?: CognitoClient;
	readonly timeoutMs?: number;
}

/** Cognito's answers that mean "this refresh token will never work again". */
const REVOKED_ERRORS = new Set([
	"NotAuthorizedException",
	"RefreshTokenReuseException",
	"UserNotFoundException",
	"UserNotConfirmedException",
	"PasswordResetRequiredException",
]);

const TIMEOUT_ERRORS = new Set([
	"AbortError",
	"TimeoutError",
	"RequestTimeout",
]);

const DEADLINE = Symbol("cognito.refresh.deadline");

const errorName = (error: unknown): string =>
	error instanceof Error ? error.name : "";

export const refreshCognitoTokens = async (
	refreshToken: string,
	config: CognitoConfig,
	options: RefreshCognitoTokensOptions = {},
): Promise<CognitoRefreshResult> => {
	const client = options.client ?? getCognitoClient(config);
	const timeoutMs = options.timeoutMs ?? resolveAuthRequestTimeoutMs();
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;

	try {
		const output = await Promise.race([
			client.send(
				new GetTokensFromRefreshTokenCommand({
					ClientId: config.clientId,
					ClientSecret: config.clientSecret,
					RefreshToken: refreshToken,
				}),
				{ abortSignal: controller.signal },
			),
			new Promise<typeof DEADLINE>((resolve) => {
				timer = setTimeout(() => {
					controller.abort();
					resolve(DEADLINE);
				}, timeoutMs);
			}),
		]);
		if (output === DEADLINE) {
			return { kind: "unavailable", reason: "timeout" };
		}
		const result = output.AuthenticationResult;
		if (!result?.AccessToken) {
			return { kind: "unavailable", reason: "error" };
		}
		return {
			kind: "refreshed",
			accessToken: result.AccessToken,
			refreshToken: result.RefreshToken ?? null,
			expiresIn: result.ExpiresIn ?? null,
		};
	} catch (error) {
		const name = errorName(error);
		if (REVOKED_ERRORS.has(name)) {
			return { kind: "revoked" };
		}
		return {
			kind: "unavailable",
			reason:
				controller.signal.aborted || TIMEOUT_ERRORS.has(name)
					? "timeout"
					: "error",
		};
	} finally {
		clearTimeout(timer);
	}
};
