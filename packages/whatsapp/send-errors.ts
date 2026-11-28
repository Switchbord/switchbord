// ---------------------------------------------------------------------------
// BORD-1093 (MSG-18 / WRK-08): Meta Cloud API send-error classification.
// ---------------------------------------------------------------------------
//
// A pure table that maps a Graph API error response (HTTP status + `error.code`)
// to a retry class. The outbound send handler applies the class; the worker
// consumes it (W1 / BORD-1089). Build decisions around `code` — Meta documents
// that the HTTP status and `error_subcode` are not reliable signals.
//
// Sources, checked 2026-11-16:
//   - developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes
//     (formerly /docs/whatsapp/cloud-api/support/error-codes)
//     ("Throttling errors": 4, 80007, 130429, 131048, 131056; 131042 =
//     "Business eligibility payment issue"; 131049 = "not delivered to
//     maintain healthy ecosystem engagement — wait at least 24 hours").
//   - packages/ai/src/prompts.ts (131049: "Wait 24h before retry").
//   - docs/META_WHATSAPP_CLOUD_API.md §7.3 is NOT authoritative: several rows
//     (131000 "auth failure", 131042 "business not verified", 131049 "consent
//     required") disagree with Meta's table, so it was not used.
//
// Unknown codes are classified `transient` (bounded backoff retry). That keeps
// today's behaviour for anything not in the table: a Meta error response means
// Meta did not accept the message, so a retry cannot double-send.
// ---------------------------------------------------------------------------

export type MetaSendErrorClass =
	/** Throughput/pair/app limits: requeue the same job after `retryAfterMs`. */
	| "rate_limited"
	/** Quality/spam throttles: retry only with long, bounded backoff. */
	| "backoff"
	/** Server-side or unknown failure: bounded exponential retry. */
	| "transient"
	/** The send can never succeed as-is: fail now, never retry. */
	| "permanent";

export interface MetaSendErrorClassification {
	readonly errorClass: MetaSendErrorClass;
	/** Meta `error.code`, when the response carried one. */
	readonly code: number | null;
	/** Whether an automatic retry of the same send is allowed. */
	readonly retryable: boolean;
	/**
	 * Suggested delay before the next attempt. The current worker applies its
	 * own delays (60 s for `metaRateLimitCode`, 30 s·2ⁿ otherwise); this hint
	 * is for the W1 retry policy.
	 */
	readonly retryAfterMs: number | null;
	/** Stable machine label for logs and error codes. */
	readonly label: string;
}

interface ClassEntry {
	readonly errorClass: MetaSendErrorClass;
	readonly label: string;
	readonly retryAfterMs: number | null;
}

const MINUTE_MS = 60_000;

const entry = (
	errorClass: MetaSendErrorClass,
	label: string,
	retryAfterMs: number | null = null,
): ClassEntry => ({ errorClass, label, retryAfterMs });

/** Meta error code → class. Keep in sync with the unit table in send-errors.test.ts. */
export const META_SEND_ERROR_TABLE: Readonly<Record<number, ClassEntry>> = {
	// Throttling — requeue with delay.
	4: entry("rate_limited", "app_call_rate_limit", MINUTE_MS),
	80007: entry("rate_limited", "waba_rate_limit", MINUTE_MS),
	130429: entry("rate_limited", "throughput_rate_limit", MINUTE_MS),
	131056: entry("rate_limited", "pair_rate_limit", MINUTE_MS),
	// Quality throttles — back off; hammering them hurts the number's quality.
	131048: entry("backoff", "spam_rate_limit", 15 * MINUTE_MS),
	131064: entry("backoff", "template_classification_limit", 60 * MINUTE_MS),
	132069: entry("backoff", "flow_throttled", 60 * MINUTE_MS),
	// Server-side / temporary — bounded retry.
	1: entry("transient", "api_unknown", 30_000),
	2: entry("transient", "api_service_unavailable", 30_000),
	131000: entry("transient", "something_went_wrong", 30_000),
	131016: entry("transient", "service_unavailable", 30_000),
	131057: entry("transient", "account_maintenance_mode", 5 * MINUTE_MS),
	133004: entry("transient", "server_temporarily_unavailable", 30_000),
	// Permanent — fail without retry.
	0: entry("permanent", "auth_exception"),
	3: entry("permanent", "api_method_capability"),
	10: entry("permanent", "permission_denied"),
	100: entry("permanent", "invalid_parameter"),
	190: entry("permanent", "access_token_expired"),
	368: entry("permanent", "temporarily_blocked_policy"),
	130472: entry("permanent", "user_in_experiment"),
	130497: entry("permanent", "country_restricted"),
	131005: entry("permanent", "access_denied"),
	131008: entry("permanent", "required_parameter_missing"),
	131009: entry("permanent", "parameter_value_invalid"),
	131021: entry("permanent", "recipient_is_sender"),
	131026: entry("permanent", "message_undeliverable"),
	131031: entry("permanent", "account_locked"),
	131037: entry("permanent", "display_name_not_approved"),
	131042: entry("permanent", "business_eligibility_payment"),
	131045: entry("permanent", "phone_number_registration_error"),
	131047: entry("permanent", "reengagement_window_closed"),
	// Per-user marketing limit: Meta says wait ≥ 24 h and that an earlier resend
	// only fails again. The worker cannot delay 24 h today, so fail without retry.
	131049: entry("permanent", "per_user_marketing_limit"),
	131050: entry("permanent", "user_stopped_marketing"),
	131051: entry("permanent", "unsupported_message_type"),
	131052: entry("permanent", "media_download_error"),
	131053: entry("permanent", "media_upload_error"),
	132000: entry("permanent", "template_param_count_mismatch"),
	132001: entry("permanent", "template_does_not_exist"),
	132005: entry("permanent", "template_text_too_long"),
	132007: entry("permanent", "template_format_policy"),
	132012: entry("permanent", "template_param_format_mismatch"),
	132015: entry("permanent", "template_paused"),
	132016: entry("permanent", "template_disabled"),
	132068: entry("permanent", "flow_blocked"),
	133000: entry("permanent", "incomplete_deregistration"),
	133010: entry("permanent", "phone_number_not_registered"),
	135000: entry("permanent", "generic_user_error"),
	// Marketing Messages API (checked 2026-11-27):
	// developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes
	// developers.facebook.com/documentation/business-messaging/whatsapp/marketing-messages/send-marketing-messages
	// 131062: BSUID recipient not supported for this template (bid_spec/auth).
	131062: entry("permanent", "bsuid_recipient_not_supported"),
	// 131063: the WABA disabled marketing templates on Cloud API
	// (disable_marketing_messages_on_cloud_api), also on a /marketing_messages
	// CLOUD_API_FALLBACK when the MM terms are not signed.
	131063: entry("permanent", "marketing_disabled_on_cloud_api"),
	// 131055 (MM API table, "Method not allowed"): only marketing template
	// messages are supported (non-template, utility or authentication sent).
	131055: entry("permanent", "mm_only_marketing_templates"),
	// 132018 (MM API table): template validation error in the parameters.
	132018: entry("permanent", "mm_template_validation_error"),
	// 134100: /marketing_messages accepts MARKETING templates only.
	134100: entry("permanent", "mm_only_marketing_supported"),
	// 134101: template still syncing to the ad account (up to 10 min): retry later.
	134101: entry("backoff", "mm_template_syncing", 10 * MINUTE_MS),
	// 134102 (HTTP 500, with a code): ad sync failed or the WABA is not eligible
	// for / onboarded to MM API. Meta: check onboarding status, then support.
	134102: entry("permanent", "mm_template_unavailable_not_onboarded"),
};

/**
 * Codes that mean something else on POST /marketing_messages (MM API table
 * of developers.facebook.com/documentation/business-messaging/whatsapp/support/error-codes).
 * 131009 there is "Ad syncing may be incomplete. Wait 10 minutes and try
 * again"; on Cloud API it stays a permanent invalid parameter.
 */
export const META_MM_SEND_ERROR_OVERRIDES: Readonly<
	Record<number, ClassEntry>
> = {
	131009: entry("backoff", "mm_ad_sync_incomplete", 10 * MINUTE_MS),
};

const toCode = (value: unknown): number | null => {
	if (typeof value === "number" && Number.isInteger(value)) {
		return value;
	}
	if (typeof value === "string" && /^\d+$/.test(value.trim())) {
		return Number(value.trim());
	}
	return null;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
	typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

export interface MetaGraphErrorDetails {
	readonly code: number | null;
	readonly message: string | null;
}

/**
 * Read `{ error: { code, message } }` (or a bare `{ code, message }`) from a
 * Graph API error body. Never throws.
 */
export const extractMetaGraphError = (raw: unknown): MetaGraphErrorDetails => {
	const record = asRecord(raw);
	const errorRecord = asRecord(record?.error) ?? record;
	const message = errorRecord?.message;
	return {
		code: toCode(errorRecord?.code),
		message: typeof message === "string" && message.length > 0 ? message : null,
	};
};

/**
 * Classify a Meta send error. `code` wins over `httpStatus`; without a code,
 * 4xx/5xx are treated as transient (bounded retry), never as permanent.
 * A 5xx without a code is also *ambiguous* (see `isAmbiguousMetaHttpFailure`):
 * callers with a double-send guard must not re-POST it.
 */
export const classifyMetaSendError = (input: {
	readonly code?: number | null;
	readonly httpStatus?: number | null;
	/** Which endpoint answered: "mm" applies META_MM_SEND_ERROR_OVERRIDES. */
	readonly api?: "cloud" | "mm";
}): MetaSendErrorClassification => {
	const code = input.code ?? null;
	if (code !== null) {
		const known =
			(input.api === "mm" ? META_MM_SEND_ERROR_OVERRIDES[code] : undefined) ??
			META_SEND_ERROR_TABLE[code];
		if (known) {
			return {
				errorClass: known.errorClass,
				code,
				retryable: known.errorClass !== "permanent",
				retryAfterMs: known.retryAfterMs,
				label: known.label,
			};
		}
		// Graph API permission family (200-299) is permanent.
		if (code >= 200 && code <= 299) {
			return {
				errorClass: "permanent",
				code,
				retryable: false,
				retryAfterMs: null,
				label: "api_permission",
			};
		}
	}
	const httpStatus = input.httpStatus ?? null;
	if (httpStatus === 429) {
		return {
			errorClass: "rate_limited",
			code,
			retryable: true,
			retryAfterMs: MINUTE_MS,
			label: "http_429",
		};
	}
	return {
		errorClass: "transient",
		code,
		retryable: true,
		retryAfterMs: 30_000,
		label:
			code !== null
				? "unclassified_meta_error"
				: isAmbiguousMetaHttpFailure({ code, httpStatus })
					? "http_5xx_no_error_code"
					: "unclassified_http_error",
	};
};

/**
 * A 5xx without a Graph error code is an ambiguous outcome: Meta's edge can
 * answer 500/502/503/504 after the request reached Meta, possibly after the
 * message was accepted. Treat it like a timeout (outcome unknown, never
 * re-POST) when a double-send guard is on. Coded 5xx (1, 2, 131000, 131016,
 * 133004) are real Graph rejections and stay transient.
 */
export const isAmbiguousMetaHttpFailure = (input: {
	readonly code?: number | null;
	readonly httpStatus?: number | null;
}): boolean =>
	(input.code ?? null) === null &&
	typeof input.httpStatus === "number" &&
	input.httpStatus >= 500 &&
	input.httpStatus <= 599;

const PRE_SEND_NETWORK_ERROR_CODES = new Set([
	"ENOTFOUND",
	"EAI_AGAIN",
	"ECONNREFUSED",
	"EHOSTUNREACH",
	"ENETUNREACH",
	"UND_ERR_CONNECT_TIMEOUT",
	"CERT_HAS_EXPIRED",
	"DEPTH_ZERO_SELF_SIGNED_CERT",
	"ERR_TLS_CERT_ALTNAME_INVALID",
	"UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

const readErrorCode = (value: unknown): string | null => {
	const record = asRecord(value);
	const code = record?.code;
	return typeof code === "string" ? code : null;
};

/**
 * True when a fetch failure provably happened before the request body could
 * reach Meta (DNS, connect refused/unreachable, connect timeout, TLS). Only
 * these are safe to retry after a send attempt; a timeout, abort or socket
 * reset after connect is ambiguous — Meta may already have accepted.
 */
export const isPreSendNetworkError = (error: unknown): boolean => {
	if (!(error instanceof Error)) {
		return false;
	}
	if (error.name === "AbortError" || error.name === "TimeoutError") {
		return false;
	}
	const codes = [readErrorCode(error), readErrorCode(error.cause)];
	return codes.some(
		(code) => code !== null && PRE_SEND_NETWORK_ERROR_CODES.has(code),
	);
};

/** Default deadline for a Meta send request (BORD-1093, MSG-16). */
export const DEFAULT_META_SEND_TIMEOUT_MS = 15_000;

/**
 * Resolve the send deadline from a raw `META_SEND_TIMEOUT_MS` value
 * (1 s – 120 s), falling back to {@link DEFAULT_META_SEND_TIMEOUT_MS}.
 */
export const resolveMetaSendTimeoutMs = (raw: string | undefined): number => {
	const parsed = Number(raw?.trim());
	if (!Number.isFinite(parsed) || parsed < 1_000 || parsed > 120_000) {
		return DEFAULT_META_SEND_TIMEOUT_MS;
	}
	return Math.floor(parsed);
};
