import { type Env, getSiteOrigin } from "./config";
import {
	type IdentityOp,
	type IdentityResult,
	PROVISION_BUDGET_MS,
} from "./identity";
import {
	CONFIRMATION_SUBJECT,
	type EmailKind,
	RECOVERY_SUBJECT,
	renderEmail,
} from "./templates";
import type {
	CustomMessageEvent,
	PostConfirmationEvent,
	PreSignUpEvent,
	PreTokenGenerationEvent,
	StringMap,
	UserMigrationEvent,
} from "./types";

/** Per-trigger logic (ADR impl/adr/auth.md §3.6). Identity = C1: `custom:uid` = auth.users.id. */
export type Outcome =
	| "migrated"
	| "allowed"
	| "provisioned"
	| "issued"
	| "issued_provision_skipped"
	| "issued_provision_failed"
	| "rendered"
	| "passthrough";

export interface TriggerContext {
	env: Env;
	identity(
		op: IdentityOp,
		payload: Record<string, unknown>,
		timeoutMs?: number,
	): Promise<IdentityResult>;
}

/** Refuses a trigger: the handler logs `outcome` and throws the one generic error. */
export class Rejection extends Error {
	constructor(
		readonly outcome: "rejected" | "invalid_event" | "unknown_source",
	) {
		super(outcome);
		this.name = "Rejection";
	}
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Same limits as the identity endpoint's input schema (PR D).
const EMAIL = /^[^\s@]+@[^\s@]+$/;
const MAX_EMAIL_LENGTH = 320;
const MAX_NAME_LENGTH = 256;

const uuidOf = (value: unknown) =>
	typeof value === "string" && UUID.test(value)
		? value.toLowerCase()
		: undefined;

const emailOf = (value: unknown) => {
	const email = typeof value === "string" ? value.trim().toLowerCase() : "";
	return email.length <= MAX_EMAIL_LENGTH && EMAIL.test(email)
		? email
		: undefined;
};

const nameOf = (value: unknown) => {
	const name = typeof value === "string" ? value.trim() : "";
	return name && name.length <= MAX_NAME_LENGTH ? name : undefined;
};

// Cognito attributes and claims are present or absent, never undefined/empty.
const compact = <V>(record: Record<string, V | undefined>): Record<string, V> =>
	Object.fromEntries(
		Object.entries(record).filter(([, value]) => value !== undefined),
	) as Record<string, V>;

export const userMigration = async (
	event: UserMigrationEvent,
	ctx: TriggerContext,
): Promise<Outcome> => {
	const authentication = event.triggerSource === "UserMigration_Authentication";
	const email = emailOf(event.userName); // the email typed at sign-in
	const password = event.request?.password;
	if (
		!email ||
		(authentication && (typeof password !== "string" || !password))
	) {
		throw new Rejection("invalid_event");
	}
	const result = authentication
		? await ctx.identity("migrate", { email, password })
		: await ctx.identity("lookup", { email });
	const uid = result.ok === true ? uuidOf(result.uid) : undefined;
	if (!uid) throw new Rejection("rejected");
	event.response = {
		...event.response,
		userAttributes: compact<string>({
			email,
			email_verified: "true",
			"custom:uid": uid,
			given_name: nameOf(result.firstName),
			family_name: nameOf(result.lastName),
			name: nameOf(result.fullName),
		}),
		...(authentication ? { finalUserStatus: "CONFIRMED" as const } : {}),
		messageAction: "SUPPRESS",
	};
	return "migrated";
};

export const preSignUp = async (
	event: PreSignUpEvent,
	ctx: TriggerContext,
): Promise<Outcome> => {
	// No federation yet (ADR §12).
	if (event.triggerSource === "PreSignUp_ExternalProvider") {
		throw new Rejection("rejected");
	}
	event.response = {
		...event.response,
		autoConfirmUser: false,
		autoVerifyEmail: false,
		autoVerifyPhone: false,
	};
	if (event.triggerSource === "PreSignUp_AdminCreateUser") return "allowed";
	const attributes = event.request?.userAttributes ?? {};
	const email = emailOf(attributes.email);
	const uid = uuidOf(attributes["custom:uid"]);
	// Our server mints custom:uid in SignUp; without it the user never gets tokens.
	if (!email || !uid) throw new Rejection("invalid_event");
	// custom:uid is the identity (C1): refuse the email of an (unmigrated) legacy
	// auth.users row AND a uid that already exists, else a direct SignUp with a
	// victim's uid would get tokens for that uid.
	const result = await ctx.identity("signup-check", { email, uid });
	if (result.ok !== true || result.allowed !== true) {
		throw new Rejection("rejected");
	}
	return "allowed";
};

const provisionPayload = (attributes: StringMap) => {
	const uid = uuidOf(attributes["custom:uid"]);
	const email = emailOf(attributes.email);
	if (!uid || !email) return undefined;
	return compact<string>({
		uid,
		email,
		firstName: nameOf(attributes.given_name),
		lastName: nameOf(attributes.family_name),
		fullName: nameOf(attributes.name),
	});
};

const provisioned = (result: IdentityResult) =>
	result.ok === true &&
	(result.status === "created" || result.status === "exists");

export const postConfirmation = async (
	event: PostConfirmationEvent,
	ctx: TriggerContext,
): Promise<Outcome> => {
	if (event.triggerSource === "PostConfirmation_ConfirmForgotPassword") {
		return "passthrough";
	}
	const payload = provisionPayload(event.request?.userAttributes ?? {});
	if (!payload) throw new Rejection("invalid_event");
	if (!provisioned(await ctx.identity("provision", payload))) {
		throw new Rejection("rejected");
	}
	return "provisioned";
};

export const preTokenGeneration = async (
	event: PreTokenGenerationEvent,
	ctx: TriggerContext,
): Promise<Outcome> => {
	const attributes = event.request?.userAttributes ?? {};
	const uid = uuidOf(attributes["custom:uid"]);
	// V2_0 only: a V1_0 response silently drops access-token claims.
	if (event.version !== "2" || !uid) throw new Rejection("invalid_event");
	const email = emailOf(attributes.email);
	const emailVerified =
		email !== undefined && attributes.email_verified === "true";
	const identity = { uid, role: "authenticated" };
	event.response = {
		...event.response,
		claimsAndScopeOverrideDetails: {
			idTokenGeneration: { claimsToAddOrOverride: identity },
			accessTokenGeneration: {
				claimsToAddOrOverride: compact<string | boolean>({
					...identity,
					sb_email: email,
					sb_email_verified: emailVerified,
					sb_first_name: nameOf(attributes.given_name),
					sb_last_name: nameOf(attributes.family_name),
					sb_full_name: nameOf(attributes.name),
				}),
			},
		},
	};
	if (event.triggerSource !== "TokenGeneration_Authentication") return "issued";

	// Best effort: repair a missing auth.users row (post-confirmation failed).
	// Never for an unverified email; tokens issue either way.
	const payload = emailVerified ? provisionPayload(attributes) : undefined;
	if (!payload) return "issued_provision_skipped";
	try {
		const result = await ctx.identity(
			"provision",
			payload,
			PROVISION_BUDGET_MS,
		);
		return provisioned(result) ? "issued" : "issued_provision_failed";
	} catch {
		return "issued_provision_failed";
	}
};

const TEMPLATES: Partial<
	Record<CustomMessageEvent["triggerSource"], [EmailKind, string]>
> = {
	CustomMessage_SignUp: ["confirmation", CONFIRMATION_SUBJECT],
	CustomMessage_ResendCode: ["confirmation", CONFIRMATION_SUBJECT],
	CustomMessage_ForgotPassword: ["recovery", RECOVERY_SUBJECT],
};
// Cognito sends `{####}`; HTML-significant characters would not survive escaping.
const CODE_PARAMETER = /^[{}#A-Za-z0-9_-]{1,32}$/;

export const customMessage = (
	event: CustomMessageEvent,
	ctx: TriggerContext,
): Outcome => {
	const template = TEMPLATES[event.triggerSource];
	// Other sources keep Cognito's default message: no app flow sends them.
	if (!template) return "passthrough";
	const codeParameter = event.request?.codeParameter;
	if (
		typeof codeParameter !== "string" ||
		!CODE_PARAMETER.test(codeParameter) ||
		!event.userName
	) {
		throw new Rejection("invalid_event");
	}
	const [kind, subject] = template;
	event.response = {
		...event.response,
		emailSubject: subject,
		emailMessage: renderEmail(kind, {
			siteOrigin: getSiteOrigin(ctx.env),
			userName: event.userName,
			codeParameter,
			next: event.request.clientMetadata?.next,
		}),
	};
	return "rendered";
};
