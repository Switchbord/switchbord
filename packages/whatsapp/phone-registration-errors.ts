// ---------------------------------------------------------------------------
// BORD-1133: Meta phone-number registration errors → operator-safe codes.
//
// Pure and browser-safe (no imports at all): the `@repo/whatsapp` barrel
// re-exports it and the barrel is bundled by Storybook. Detection is
// duck-typed (`name === "MetaPhoneNumberApiError"`) so it also works with route
// test doubles and across module instances.
//
// `detail` carries ONLY Meta's `error.message` plus `error.error_data.details`
// (Meta's documented handling key, never the request). Callers pass the PIN /
// token through `redact` as defence in depth.
// ---------------------------------------------------------------------------

export type PhoneRegistrationErrorCode =
	| "pin_mismatch"
	| "verification_required"
	| "pin_attempts_locked"
	| "pin_entered_too_quickly"
	| "recently_deleted_retry_later"
	| "registration_rate_limited"
	| "incomplete_deregistration"
	| "meta_temporarily_unavailable"
	| "number_in_maintenance"
	| "capi_companion_linked"
	| "already_verified"
	| "verification_code_invalid"
	| "account_restricted"
	| "migration_not_supported"
	| "meta_permission_denied"
	| "meta_token_invalid"
	| "meta_invalid_request"
	| "registration_failed";

export interface PhoneRegistrationErrorRule {
	readonly error: PhoneRegistrationErrorCode;
	readonly httpStatus: number;
	readonly retryAfterSec?: number;
}

export interface PhoneRegistrationErrorMapping
	extends PhoneRegistrationErrorRule {
	readonly metaCode?: number;
	readonly fbtraceId?: string;
	readonly detail?: string;
}

export interface MapPhoneRegistrationErrorOptions {
	/** Secret values (PIN, access token) scrubbed from `detail`. */
	readonly redact?: readonly (string | null | undefined)[];
}

export interface MetaPhoneNumberApiErrorLike extends Error {
	readonly name: "MetaPhoneNumberApiError";
	readonly code?: unknown;
	readonly fbtraceId?: unknown;
	readonly raw?: unknown;
}

const rule = (
	error: PhoneRegistrationErrorCode,
	httpStatus: number,
	retryAfterSec?: number,
): PhoneRegistrationErrorRule =>
	retryAfterSec === undefined
		? { error, httpStatus }
		: { error, httpStatus, retryAfterSec };

const TEMPORARILY_UNAVAILABLE = rule("meta_temporarily_unavailable", 503);
const PERMISSION_DENIED = rule("meta_permission_denied", 403);

/** Meta error code → operator-safe code (code-audit §8f, CONTRACT table). */
export const PHONE_REGISTRATION_ERROR_TABLE: Readonly<
	Record<number, PhoneRegistrationErrorRule>
> = {
	133005: rule("pin_mismatch", 409),
	133006: rule("verification_required", 409),
	133008: rule("pin_attempts_locked", 429),
	133009: rule("pin_entered_too_quickly", 429),
	133015: rule("recently_deleted_retry_later", 409, 300),
	133016: rule("registration_rate_limited", 429, 259_200),
	133000: rule("incomplete_deregistration", 409),
	133004: TEMPORARILY_UNAVAILABLE,
	131000: TEMPORARILY_UNAVAILABLE,
	131014: TEMPORARILY_UNAVAILABLE,
	1: TEMPORARILY_UNAVAILABLE,
	2: TEMPORARILY_UNAVAILABLE,
	2494100: rule("number_in_maintenance", 503),
	133012: rule("capi_companion_linked", 409),
	136024: rule("already_verified", 200),
	136025: rule("verification_code_invalid", 400),
	131031: rule("account_restricted", 403),
	200: PERMISSION_DENIED,
	10: PERMISSION_DENIED,
	190: rule("meta_token_invalid", 403),
	100: rule("meta_invalid_request", 400),
};

const MIGRATION_NOT_SUPPORTED = rule("migration_not_supported", 409);
const REGISTRATION_FAILED = rule("registration_failed", 502);
const MAX_DETAIL_LENGTH = 1000;
const MIN_REDACT_LENGTH = 4;
const REDACTED = "[redacted]";
const TRACE_ID = /^[A-Za-z0-9_-]{1,64}$/;

type JsonRecord = Record<string, unknown>;

const asRecord = (value: unknown): JsonRecord | null =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as JsonRecord)
		: null;

const asText = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim().length > 0
		? value.trim()
		: undefined;

const asCode = (value: unknown): number | undefined => {
	if (typeof value === "number" && Number.isInteger(value) && value > 0) {
		return value;
	}
	if (typeof value === "string" && /^\d+$/.test(value.trim())) {
		const parsed = Number(value.trim());
		return parsed > 0 ? parsed : undefined;
	}
	return undefined;
};

const graphErrorRecord = (raw: unknown): JsonRecord | null => {
	const record = asRecord(raw);
	return asRecord(record?.error) ?? null;
};

/** `error.error_data.details` from a Graph error body (object or JSON string). */
export const extractMetaErrorDetails = (raw: unknown): string | undefined => {
	const errorData = graphErrorRecord(raw)?.error_data;
	const record = asRecord(errorData);
	if (record) return asText(record.details);
	if (typeof errorData === "string") {
		try {
			return asText(asRecord(JSON.parse(errorData))?.details);
		} catch {
			return undefined;
		}
	}
	return undefined;
};

export const isMetaPhoneNumberApiErrorLike = (
	error: unknown,
): error is MetaPhoneNumberApiErrorLike =>
	error instanceof Error && error.name === "MetaPhoneNumberApiError";

/** Rule for a Meta error code, or undefined when the code is not in the table. */
export const resolvePhoneRegistrationErrorRule = (
	code: number | undefined,
): PhoneRegistrationErrorRule | undefined => {
	if (code === undefined) return undefined;
	const known = PHONE_REGISTRATION_ERROR_TABLE[code];
	if (known) return known;
	if (code >= 2_388_000 && code <= 2_388_999) return MIGRATION_NOT_SUPPORTED;
	return undefined;
};

const redactSecrets = (
	text: string,
	redact: MapPhoneRegistrationErrorOptions["redact"],
): string => {
	let output = text;
	for (const secret of redact ?? []) {
		const value = secret?.trim();
		if (!value || value.length < MIN_REDACT_LENGTH) continue;
		const spellings = [value, JSON.stringify(value).slice(1, -1)];
		try {
			spellings.push(encodeURIComponent(value));
		} catch {
			// A malformed surrogate has no URI-encoded representation.
		}
		for (const spelling of new Set(spellings)) {
			output = output.split(spelling).join(REDACTED);
		}
	}
	return output;
};

const buildDetail = (
	error: MetaPhoneNumberApiErrorLike,
	options: MapPhoneRegistrationErrorOptions | undefined,
): string | undefined => {
	const message =
		asText(graphErrorRecord(error.raw)?.message) ?? asText(error.message);
	const details = extractMetaErrorDetails(error.raw);
	const joined = [message, details].filter(Boolean).join(" — ");
	if (!joined) return undefined;
	return redactSecrets(joined, options?.redact).slice(0, MAX_DETAIL_LENGTH);
};

/**
 * Map any thrown value from a phone-number Graph call to an operator-safe
 * `{ error, httpStatus, retryAfterSec?, metaCode?, fbtraceId?, detail? }`.
 * Non-Meta errors map to `registration_failed` 502 WITHOUT a detail, so an
 * internal error message can never reach the browser through this path.
 */
export const mapPhoneRegistrationError = (
	error: unknown,
	options?: MapPhoneRegistrationErrorOptions,
): PhoneRegistrationErrorMapping => {
	if (!isMetaPhoneNumberApiErrorLike(error)) return REGISTRATION_FAILED;

	const graphError = graphErrorRecord(error.raw);
	const metaCode = asCode(error.code) ?? asCode(graphError?.code);
	const fbtraceId = asText(error.fbtraceId) ?? asText(graphError?.fbtrace_id);
	const detail = buildDetail(error, options);
	const mapped =
		resolvePhoneRegistrationErrorRule(metaCode) ?? REGISTRATION_FAILED;

	return {
		...mapped,
		...(metaCode !== undefined ? { metaCode } : {}),
		...(fbtraceId &&
		TRACE_ID.test(fbtraceId) &&
		redactSecrets(fbtraceId, options?.redact) === fbtraceId
			? { fbtraceId }
			: {}),
		...(detail ? { detail } : {}),
	};
};
