import { ConfigError, type Env, getIdentityConfig } from "./config";
import { callIdentity, IdentityError, type IdentityFailure } from "./identity";
import type { SecretCache } from "./secret";
import {
	customMessage,
	type Outcome,
	postConfirmation,
	preSignUp,
	preTokenGeneration,
	Rejection,
	type TriggerContext,
	userMigration,
} from "./triggers";
import { type CognitoTriggerEvent, TRIGGER_SOURCES } from "./types";

export { IDENTITY_TIMEOUT_MS, PROVISION_BUDGET_MS } from "./identity";

/** The only error this Lambda ever returns to Cognito (and so to the app). */
export const GENERIC_ERROR_MESSAGE = "Request rejected";

export interface HandlerDeps {
	env: Env;
	fetch: typeof fetch;
	now: () => number;
	secrets: SecretCache;
	log: (line: string) => void;
}

type LoggedOutcome = Outcome | Rejection["outcome"] | IdentityFailure | "error";

const KNOWN_SOURCES: ReadonlySet<string> = new Set(TRIGGER_SOURCES);

const route = (
	event: CognitoTriggerEvent,
	ctx: TriggerContext,
): Outcome | Promise<Outcome> => {
	switch (event.triggerSource) {
		case "UserMigration_Authentication":
		case "UserMigration_ForgotPassword":
			return userMigration(event, ctx);
		case "PreSignUp_SignUp":
		case "PreSignUp_AdminCreateUser":
		case "PreSignUp_ExternalProvider":
			return preSignUp(event, ctx);
		case "PostConfirmation_ConfirmSignUp":
		case "PostConfirmation_ConfirmForgotPassword":
			return postConfirmation(event, ctx);
		case "TokenGeneration_HostedAuth":
		case "TokenGeneration_Authentication":
		case "TokenGeneration_NewPasswordChallenge":
		case "TokenGeneration_AuthenticateDevice":
		case "TokenGeneration_RefreshTokens":
			return preTokenGeneration(event, ctx);
		case "CustomMessage_SignUp":
		case "CustomMessage_AdminCreateUser":
		case "CustomMessage_ResendCode":
		case "CustomMessage_ForgotPassword":
		case "CustomMessage_UpdateUserAttribute":
		case "CustomMessage_VerifyUserAttribute":
		case "CustomMessage_Authentication":
			return customMessage(event, ctx);
		default:
			throw new Rejection("unknown_source");
	}
};

const outcomeOf = (error: unknown): LoggedOutcome => {
	if (error instanceof Rejection) return error.outcome;
	if (error instanceof IdentityError) return error.kind;
	if (error instanceof ConfigError) return "config_error";
	return "error";
};

/**
 * One handler for every trigger of pool `sb12-users`, dispatched on
 * `triggerSource`. Logs exactly one JSON line per invocation with the trigger
 * source and outcome only: never emails, usernames, passwords, codes or bodies.
 */
export const createHandler = (deps: HandlerDeps) => {
	const ctx: TriggerContext = {
		env: deps.env,
		identity: async (op, payload, timeoutMs) =>
			callIdentity(
				{ ...deps, config: getIdentityConfig(deps.env) },
				op,
				payload,
				timeoutMs,
			),
	};
	return async <E extends CognitoTriggerEvent>(event: E): Promise<E> => {
		const source = (event as { triggerSource?: unknown } | null)?.triggerSource;
		const triggerSource =
			typeof source === "string" && KNOWN_SOURCES.has(source)
				? source
				: "unknown";
		let outcome: LoggedOutcome = "error";
		try {
			outcome = await route(event, ctx);
			return event;
		} catch (error) {
			outcome = outcomeOf(error);
			throw new Error(GENERIC_ERROR_MESSAGE);
		} finally {
			deps.log(JSON.stringify({ triggerSource, outcome }));
		}
	};
};
