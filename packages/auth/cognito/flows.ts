/**
 * Server-side Cognito flows behind the auth server actions (BORD-1112, ADR
 * §3.4). Pure functions over injectable dependencies: no Next imports, no
 * cookies; the actions apply the results.
 *
 * - Every successful sign-in verifies the new access token with the session
 *   layer's verifier before anything is returned; the ID token is dropped.
 * - `signUp` always mints `custom:uid` here (never from client input).
 * - Errors become fixed codes (./errors); responses never reveal whether an
 *   account exists (attack checklist §9 item 4).
 * - Every call has a deadline: Cognito runs our Lambda triggers (5 s budget
 *   each) inside sign-in, sign-up and confirmation, so the session layer's 2 s
 *   bound is too short here.
 */
import {
	ConfirmForgotPasswordCommand,
	ConfirmSignUpCommand,
	ForgotPasswordCommand,
	GlobalSignOutCommand,
	InitiateAuthCommand,
	RevokeTokenCommand,
	SignUpCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { sanitizeNextPath } from "../components/redirect-paths";
import {
	adminDeleteUnconfirmedUser,
	adminGetUserStatus,
	adminSetUserPassword,
	type CognitoAdminClient,
	getCognitoAdminClient,
} from "./admin";
import {
	type CognitoClient,
	computeSecretHash,
	createCognitoClient,
} from "./client";
import { type CognitoConfig, getCognitoConfig } from "./config";
import {
	type AuthErrorCode,
	type CognitoFlowOperation,
	cognitoErrorName,
	mapCognitoError,
} from "./errors";
import { type CognitoIdentity, verifyCognitoAccessToken } from "./verify";

type Env = Readonly<Record<string, string | undefined>>;

/** Two trigger invocations (5 s each, not configurable) fit in one call. */
export const COGNITO_FLOW_TIMEOUT_MS = 10_000;

export interface CognitoFlowDeps {
	readonly config: CognitoConfig;
	/** Public (unsigned) user-pool client. */
	readonly client: CognitoClient;
	/** Role-backed admin client; null = admin features off. */
	readonly admin: CognitoAdminClient | null;
	readonly verifyAccessToken: (
		token: string,
		config: CognitoConfig,
	) => Promise<CognitoIdentity>;
	/** Mints the app user id (`custom:uid`) for a new account. */
	readonly newUid: () => string;
	/** Deadline per Cognito call, retries included. */
	readonly timeoutMs: number;
}

export interface CognitoSessionTokens {
	readonly accessToken: string;
	readonly refreshToken: string | null;
}

export interface CognitoSignedInSession {
	readonly identity: CognitoIdentity;
	readonly tokens: CognitoSessionTokens;
}

export type FlowFailure = { readonly ok: false; readonly error: AuthErrorCode };
export type FlowResult = { readonly ok: true } | FlowFailure;
export type SignInResult =
	| ({ readonly ok: true } & CognitoSignedInSession)
	| FlowFailure;
export type PasswordResetResult =
	| { readonly ok: true; readonly session: CognitoSignedInSession | null }
	| FlowFailure;

const flowClients = new Map<string, CognitoClient>();
let overridesForTests: Partial<CognitoFlowDeps> | null = null;

/** Test seam: replace any dependency `createCognitoFlowDeps` builds (null restores). */
export const setCognitoFlowDepsForTests = (
	overrides: Partial<CognitoFlowDeps> | null,
): void => {
	overridesForTests = overrides;
};

const flowClientFor = (config: CognitoConfig): CognitoClient => {
	const key = `${config.userPoolId}|${config.clientId}`;
	let client = flowClients.get(key);
	if (!client) {
		client = createCognitoClient(config, {
			timeoutMs: COGNITO_FLOW_TIMEOUT_MS,
		});
		flowClients.set(key, client);
	}
	return client;
};

/** Production dependencies (throws CognitoConfigError when misconfigured). */
export const createCognitoFlowDeps = async (
	env: Env = process.env,
): Promise<CognitoFlowDeps> => {
	const overrides = overridesForTests ?? {};
	const config = overrides.config ?? getCognitoConfig(env);
	return {
		config,
		client: overrides.client ?? flowClientFor(config),
		admin:
			overrides.admin !== undefined
				? overrides.admin
				: await getCognitoAdminClient(config, env),
		verifyAccessToken: overrides.verifyAccessToken ?? verifyCognitoAccessToken,
		newUid: overrides.newUid ?? (() => globalThis.crypto.randomUUID()),
		timeoutMs: overrides.timeoutMs ?? COGNITO_FLOW_TIMEOUT_MS,
	};
};

const DEADLINE = Symbol("cognito.flow.deadline");

class CognitoDeadlineError extends Error {
	constructor() {
		super("Cognito call timed out");
		this.name = "TimeoutError";
	}
}

/** Runs `run` with a deadline of `timeoutMs`; the signal aborts at the deadline. */
const withDeadline = async <Output>(
	deps: Pick<CognitoFlowDeps, "timeoutMs">,
	run: (abortSignal: AbortSignal) => Promise<Output>,
): Promise<Output> => {
	const controller = new AbortController();
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		const output = await Promise.race([
			run(controller.signal),
			new Promise<typeof DEADLINE>((resolve) => {
				timer = setTimeout(() => {
					controller.abort();
					resolve(DEADLINE);
				}, deps.timeoutMs);
			}),
		]);
		if (output === DEADLINE) {
			throw new CognitoDeadlineError();
		}
		return output;
	} finally {
		clearTimeout(timer);
	}
};

/** `send` without the SDK's per-command overloads (inputs stay typed by each `new XCommand`). */
type LooseSend = (
	command: unknown,
	options: { readonly abortSignal: AbortSignal },
) => Promise<unknown>;

const send = <Output>(
	deps: Pick<CognitoFlowDeps, "timeoutMs">,
	client: CognitoClient,
	command: unknown,
): Promise<Output> =>
	withDeadline(
		deps,
		(abortSignal) =>
			(client as unknown as { send: LooseSend }).send(command, {
				abortSignal,
			}) as Promise<Output>,
	);

/** Error class only: never an email, password, code or Cognito message. */
const logFailure = (flow: string, error: unknown): void => {
	console.warn(
		`[auth/cognito] ${flow} failed (${cognitoErrorName(error) || "unknown"})`,
	);
};

const fail = (flow: CognitoFlowOperation, error: unknown): FlowFailure => {
	const code = mapCognitoError(error, flow);
	if (code === "unexpected") {
		logFailure(flow, error);
	}
	return { ok: false, error: code };
};

/** GoTrue stores emails lowercased; the pool is case-insensitive anyway. */
const normaliseEmail = (email: string): string => email.trim().toLowerCase();

interface AuthenticationResultShape {
	readonly AuthenticationResult?: {
		readonly AccessToken?: string;
		readonly RefreshToken?: string;
	};
}

const passwordSignIn = async (
	deps: CognitoFlowDeps,
	username: string,
	password: string,
): Promise<SignInResult> => {
	let output: AuthenticationResultShape;
	try {
		output = await send<AuthenticationResultShape>(
			deps,
			deps.client,
			new InitiateAuthCommand({
				AuthFlow: "USER_PASSWORD_AUTH",
				ClientId: deps.config.clientId,
				AuthParameters: {
					USERNAME: username,
					PASSWORD: password,
					SECRET_HASH: computeSecretHash(username, deps.config),
				},
			}),
		);
	} catch (error) {
		return fail("sign_in", error);
	}
	// A challenge (no tokens) is not a flow this app supports (MFA is off).
	const accessToken = output.AuthenticationResult?.AccessToken;
	if (!accessToken) {
		logFailure("sign_in", { name: "ChallengeOrNoTokens" });
		return { ok: false, error: "unexpected" };
	}
	try {
		const identity = await deps.verifyAccessToken(accessToken, deps.config);
		return {
			ok: true,
			identity,
			tokens: {
				accessToken,
				refreshToken: output.AuthenticationResult?.RefreshToken ?? null,
			},
		};
	} catch (error) {
		logFailure("sign_in token verification", error);
		return { ok: false, error: "unexpected" };
	}
};

export const signInWithPassword = async (
	deps: CognitoFlowDeps,
	input: { readonly email: string; readonly password: string },
): Promise<SignInResult> =>
	passwordSignIn(deps, normaliseEmail(input.email), input.password);

export interface SignUpInput {
	readonly email: string;
	readonly password: string;
	readonly firstName?: string;
	readonly lastName?: string;
	readonly next?: string | null;
}

const nameAttributes = (input: SignUpInput) => {
	const firstName = input.firstName?.trim() ?? "";
	const lastName = input.lastName?.trim() ?? "";
	const fullName = [firstName, lastName].filter(Boolean).join(" ");
	return [
		...(firstName ? [{ Name: "given_name", Value: firstName }] : []),
		...(lastName ? [{ Name: "family_name", Value: lastName }] : []),
		...(fullName ? [{ Name: "name", Value: fullName }] : []),
	];
};

/**
 * Always the generic "Account created" success unless the input is invalid
 * or the caller is throttled. An existing account (UsernameExists) or a
 * pre-sign-up rejection (a legacy user not migrated yet) looks the same.
 */
export const signUp = async (
	deps: CognitoFlowDeps,
	input: SignUpInput,
): Promise<FlowResult> => {
	const username = normaliseEmail(input.email);
	const attempt = () =>
		send(
			deps,
			deps.client,
			new SignUpCommand({
				ClientId: deps.config.clientId,
				SecretHash: computeSecretHash(username, deps.config),
				Username: username,
				Password: input.password,
				UserAttributes: [
					{ Name: "email", Value: username },
					// Server-minted, immutable in the pool (C1). Never client input.
					{ Name: "custom:uid", Value: deps.newUid() },
					...nameAttributes(input),
				],
				// Read by the custom-message trigger for the confirmation link.
				ClientMetadata: { next: sanitizeNextPath(input.next ?? null) },
			}),
		);

	const settle = (error: unknown): FlowResult | "exists" => {
		const name = cognitoErrorName(error);
		if (name === "UsernameExistsException") return "exists";
		if (name === "UserLambdaValidationException") return { ok: true };
		return fail("sign_up", error);
	};

	try {
		await attempt();
		return { ok: true };
	} catch (error) {
		const outcome = settle(error);
		if (outcome !== "exists") {
			return outcome;
		}
	}

	// Pre-hijack defence (§9 item 6): an UNCONFIRMED account with this email
	// was registered by someone who never proved the inbox. With the admin
	// role, replace it once with this sign-up. Never resend its code.
	if (
		!deps.admin ||
		(await adminGetUserStatus(deps.admin, username)) !== "UNCONFIRMED" ||
		!(await adminDeleteUnconfirmedUser(deps.admin, username))
	) {
		return { ok: true };
	}
	try {
		await attempt();
		return { ok: true };
	} catch (error) {
		const outcome = settle(error);
		return outcome === "exists" ? { ok: true } : outcome;
	}
};

export const confirmSignUp = async (
	deps: CognitoFlowDeps,
	input: { readonly username: string; readonly code: string },
): Promise<FlowResult> => {
	try {
		await send(
			deps,
			deps.client,
			new ConfirmSignUpCommand({
				ClientId: deps.config.clientId,
				SecretHash: computeSecretHash(input.username, deps.config),
				Username: input.username,
				ConfirmationCode: input.code,
			}),
		);
		return { ok: true };
	} catch (error) {
		return fail("confirm_sign_up", error);
	}
};

/** Always succeeds: the answer never depends on whether the account exists. */
export const requestPasswordReset = async (
	deps: CognitoFlowDeps,
	input: { readonly email: string },
): Promise<{ readonly ok: true }> => {
	const username = normaliseEmail(input.email);
	try {
		await send(
			deps,
			deps.client,
			new ForgotPasswordCommand({
				ClientId: deps.config.clientId,
				SecretHash: computeSecretHash(username, deps.config),
				Username: username,
			}),
		);
	} catch (error) {
		logFailure("forgot_password", error);
	}
	return { ok: true };
};

/**
 * ConfirmForgotPassword with the code from the reset link, then a fresh
 * sign-in with the Cognito username. If only the sign-in fails, the password
 * is still changed: success without a session (the user signs in again).
 */
export const completePasswordReset = async (
	deps: CognitoFlowDeps,
	input: {
		readonly username: string;
		readonly code: string;
		readonly password: string;
	},
): Promise<PasswordResetResult> => {
	try {
		await send(
			deps,
			deps.client,
			new ConfirmForgotPasswordCommand({
				ClientId: deps.config.clientId,
				SecretHash: computeSecretHash(input.username, deps.config),
				Username: input.username,
				ConfirmationCode: input.code,
				Password: input.password,
			}),
		);
	} catch (error) {
		return fail("confirm_forgot_password", error);
	}
	const signedIn = await passwordSignIn(deps, input.username, input.password);
	return {
		ok: true,
		session: signedIn.ok
			? { identity: signedIn.identity, tokens: signedIn.tokens }
			: null,
	};
};

/** A signed-in password change: only with the admin role (else unavailable). */
export const setPasswordForSignedInUser = async (
	deps: CognitoFlowDeps,
	input: { readonly username: string; readonly password: string },
): Promise<FlowResult> => {
	if (!deps.admin) {
		return { ok: false, error: "session_missing" };
	}
	const admin = deps.admin;
	try {
		await withDeadline(deps, () =>
			adminSetUserPassword(admin, input.username, input.password),
		);
		return { ok: true };
	} catch (error) {
		return fail("set_password", error);
	}
};

/** Best-effort upstream revocation; never throws. */
export const signOutEverywhere = async (
	deps: CognitoFlowDeps,
	tokens: {
		readonly accessToken: string | null;
		readonly refreshToken: string | null;
	},
): Promise<void> => {
	const results = await Promise.allSettled([
		tokens.accessToken
			? send(
					deps,
					deps.client,
					new GlobalSignOutCommand({ AccessToken: tokens.accessToken }),
				)
			: Promise.resolve(),
		tokens.refreshToken
			? send(
					deps,
					deps.client,
					new RevokeTokenCommand({
						Token: tokens.refreshToken,
						ClientId: deps.config.clientId,
						ClientSecret: deps.config.clientSecret,
					}),
				)
			: Promise.resolve(),
	]);
	for (const result of results) {
		if (result.status === "rejected") {
			logFailure("sign_out", result.reason);
		}
	}
};
