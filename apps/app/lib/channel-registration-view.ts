/**
 * BORD-1133 — browser-safe view helpers for WhatsApp number registration.
 *
 * The UI never imports the server helper (`lib/meta-phone-registration.ts`).
 * It talks to `GET|POST /api/settings/channels/{channelId}/registration` and
 * reads the `registration` outcome of the import routes over HTTP, so this
 * module carries its own client-side types for that JSON plus the pure
 * derivations the panel and the welcome wizard need (badge, i18n keys,
 * remaining attempts, input normalisation). Keep it free of server imports.
 */

// ── HTTP contract types ─────────────────────────────────────────────────────

/** Every `meta.*` value: `null` = Meta did not return it (unknown). */
/** Identity-only precondition for provider writes. */
export const formatRegistrationTarget = (
	phoneNumberId: string,
	wabaId: string | null | undefined,
) => `"${phoneNumberId.trim()}:${wabaId?.trim() || ""}"`;

export type RegistrationMetaValue = string | boolean | null;

export const REGISTRATION_META_FIELDS = [
	"status",
	"codeVerificationStatus",
	"nameStatus",
	"newNameStatus",
	"platformType",
	"isOnBizApp",
	"accountMode",
	"qualityRating",
	"healthCanSend",
	"verifiedName",
	"displayPhoneNumber",
	"wabaReviewStatus",
] as const;

export type RegistrationMetaField = (typeof REGISTRATION_META_FIELDS)[number];

export type ChannelRegistrationMeta = {
	readonly [K in RegistrationMetaField]?: RegistrationMetaValue;
};

export interface ChannelRegistrationAttempts {
	readonly used72h: number;
	readonly localCap: number;
}

/** `200` body of `GET /api/settings/channels/{channelId}/registration`. */
export interface ChannelRegistrationStatus {
	readonly channelId: string;
	readonly phoneNumberId: string;
	readonly meta: ChannelRegistrationMeta;
	readonly needsRegistration: boolean;
	readonly canRegister: boolean;
	readonly blockers: readonly string[];
	readonly attempts: ChannelRegistrationAttempts | null;
}

export type RegistrationCodeMethod = "SMS" | "VOICE";

/** Body of `POST /api/settings/channels/{channelId}/registration`. */
export type ChannelRegistrationActionRequest =
	| { readonly action: "register"; readonly pin?: string }
	| { readonly action: "reset_pin_and_register" }
	| {
			readonly action: "request_code";
			readonly codeMethod: RegistrationCodeMethod;
			readonly language?: string;
	  }
	| { readonly action: "verify_code"; readonly code: string };

export type ChannelRegistrationActionName =
	ChannelRegistrationActionRequest["action"];

/** `200` body of a POST action (fields depend on the action). */
export interface ChannelRegistrationActionSuccess {
	readonly registered?: boolean;
	readonly alreadyRegistered?: boolean;
	readonly codeRequested?: boolean;
	readonly alreadyVerified?: boolean;
	readonly verified?: boolean;
	readonly attempts?: ChannelRegistrationAttempts;
}

/** Error body of both routes (and the `failed` import outcome). */
export interface ChannelRegistrationError {
	readonly error: string;
	readonly metaCode?: number;
	readonly fbtraceId?: string;
	readonly detail?: string;
	readonly retryAfterSec?: number;
	readonly blockers?: readonly string[];
	readonly attempts?: ChannelRegistrationAttempts;
}

export const IMPORT_REGISTRATION_SKIP_REASONS = [
	"coexistence",
	"blocked",
	"budget_exhausted",
	"token_missing",
	"not_registrable",
	"not_imported",
] as const;

export type ImportRegistrationSkipReason =
	(typeof IMPORT_REGISTRATION_SKIP_REASONS)[number];

/** `registration` field of `POST /api/welcome/phones` and the meta-phone-numbers import. */
export type ImportRegistrationOutcome =
	| { readonly status: "registered"; readonly meta: ChannelRegistrationMeta }
	| {
			readonly status: "already_registered";
			readonly meta: ChannelRegistrationMeta;
	  }
	| {
			readonly status: "skipped";
			readonly reason: ImportRegistrationSkipReason | null;
			readonly blockers?: readonly string[];
			readonly attempts?: ChannelRegistrationAttempts;
	  }
	| ({ readonly status: "failed" } & ChannelRegistrationError);

// ── Fallback codes used when a response carries no usable `error` ──────────

/** GET failed without a JSON error (network error, HTML 5xx, …). */
export const REGISTRATION_STATUS_FALLBACK_ERROR = "registration_status_failed";
/** POST failed without a JSON error. */
export const REGISTRATION_ACTION_FALLBACK_ERROR = "registration_action_failed";

// ── Parsing (defensive: the browser never trusts the shape blindly) ────────

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isFiniteNumber = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value);

const readMetaValue = (value: unknown): RegistrationMetaValue =>
	typeof value === "string" || typeof value === "boolean" ? value : null;

const readStringList = (value: unknown): string[] =>
	Array.isArray(value)
		? value.filter((item): item is string => typeof item === "string")
		: [];

export const parseRegistrationMeta = (
	value: unknown,
): ChannelRegistrationMeta => {
	if (!isRecord(value)) return {};
	const meta: { [K in RegistrationMetaField]?: RegistrationMetaValue } = {};
	for (const field of REGISTRATION_META_FIELDS) {
		meta[field] = readMetaValue(value[field]);
	}
	return meta;
};

export const parseRegistrationAttempts = (
	value: unknown,
): ChannelRegistrationAttempts | null => {
	if (!isRecord(value)) return null;
	if (!isFiniteNumber(value.used72h) || !isFiniteNumber(value.localCap)) {
		return null;
	}
	return { used72h: value.used72h, localCap: value.localCap };
};

/** Returns `null` when the body is not a usable status payload. */
export const parseRegistrationStatus = (
	value: unknown,
): ChannelRegistrationStatus | null => {
	if (!isRecord(value)) return null;
	if (
		typeof value.needsRegistration !== "boolean" ||
		typeof value.canRegister !== "boolean"
	) {
		return null;
	}
	return {
		channelId: typeof value.channelId === "string" ? value.channelId : "",
		phoneNumberId:
			typeof value.phoneNumberId === "string" ? value.phoneNumberId : "",
		meta: parseRegistrationMeta(value.meta),
		needsRegistration: value.needsRegistration,
		canRegister: value.canRegister,
		blockers: readStringList(value.blockers),
		attempts: parseRegistrationAttempts(value.attempts),
	};
};

export const parseRegistrationError = (
	value: unknown,
	fallbackCode: string,
): ChannelRegistrationError => {
	if (!isRecord(value)) return { error: fallbackCode };
	const code =
		typeof value.error === "string" && value.error.trim().length > 0
			? value.error.trim()
			: fallbackCode;
	const attempts = parseRegistrationAttempts(value.attempts);
	return {
		error: code,
		...(isFiniteNumber(value.metaCode) ? { metaCode: value.metaCode } : {}),
		...(typeof value.fbtraceId === "string" && value.fbtraceId.length > 0
			? { fbtraceId: value.fbtraceId }
			: {}),
		...(typeof value.detail === "string" && value.detail.trim().length > 0
			? { detail: value.detail.trim() }
			: {}),
		...(isFiniteNumber(value.retryAfterSec) && value.retryAfterSec > 0
			? { retryAfterSec: value.retryAfterSec }
			: {}),
		...(Array.isArray(value.blockers)
			? { blockers: readStringList(value.blockers) }
			: {}),
		...(attempts ? { attempts } : {}),
	};
};

/** Returns `null` when the import response carried no (usable) outcome. */
export const parseImportRegistrationOutcome = (
	value: unknown,
): ImportRegistrationOutcome | null => {
	if (!isRecord(value)) return null;
	switch (value.status) {
		case "registered":
		case "already_registered":
			return { status: value.status, meta: parseRegistrationMeta(value.meta) };
		case "skipped": {
			const reason = IMPORT_REGISTRATION_SKIP_REASONS.find(
				(candidate) => candidate === value.reason,
			);
			const attempts = parseRegistrationAttempts(value.attempts);
			return {
				status: "skipped",
				reason: reason ?? null,
				...(Array.isArray(value.blockers)
					? { blockers: readStringList(value.blockers) }
					: {}),
				...(attempts ? { attempts } : {}),
			};
		}
		case "failed":
			return {
				status: "failed",
				...parseRegistrationError(value, REGISTRATION_ACTION_FALLBACK_ERROR),
			};
		default:
			return null;
	}
};

// ── Badge derivation ────────────────────────────────────────────────────────

export type ChannelRegistrationBadge =
	| "pending"
	| "needs_verification"
	| "connected"
	| "coexistence"
	| "unavailable";

/**
 * CONTRACT order: coexistence → connected → needs verification → pending.
 * `null` (the status GET failed or returned an unusable body) → unavailable.
 */
export const deriveRegistrationBadge = (
	status: ChannelRegistrationStatus | null | undefined,
): ChannelRegistrationBadge => {
	if (!status) return "unavailable";
	if (status.meta.isOnBizApp === true) return "coexistence";
	if (!status.needsRegistration) return "connected";
	if (status.blockers.includes("verification_required")) {
		return "needs_verification";
	}
	return "pending";
};

/** Badge for a raw Meta phone record (welcome wizard list, before save). */
export interface PhoneMetaStatusFields {
	readonly status?: RegistrationMetaValue;
	readonly platformType?: RegistrationMetaValue;
	readonly codeVerificationStatus?: RegistrationMetaValue;
	readonly isOnBizApp?: RegistrationMetaValue;
}

/** Same rules as the route's preflight; `null` when Meta reported no status. */
export const derivePhoneStatusBadge = (
	phone: PhoneMetaStatusFields,
): Exclude<ChannelRegistrationBadge, "unavailable"> | null => {
	if (phone.isOnBizApp === true) return "coexistence";
	if (typeof phone.status !== "string" || phone.status.length === 0) {
		return null;
	}
	if (phone.status === "CONNECTED" && phone.platformType === "CLOUD_API") {
		return "connected";
	}
	if (phone.codeVerificationStatus !== "VERIFIED") return "needs_verification";
	return "pending";
};

export type RegistrationBadgeTone = "success" | "warning" | "neutral";

export const registrationBadgeTone = (
	badge: ChannelRegistrationBadge,
): RegistrationBadgeTone => {
	switch (badge) {
		case "connected":
			return "success";
		case "pending":
		case "needs_verification":
			return "warning";
		default:
			return "neutral";
	}
};

/** i18n keys relative to `settings.channel.registration`. */
export const REGISTRATION_BADGE_KEYS = {
	pending: "badge.pending",
	needs_verification: "badge.needsVerification",
	connected: "badge.connected",
	coexistence: "badge.coexistence",
	unavailable: "badge.unavailable",
} as const satisfies Record<ChannelRegistrationBadge, string>;

export const registrationBadgeKey = (
	badge: ChannelRegistrationBadge,
): (typeof REGISTRATION_BADGE_KEYS)[ChannelRegistrationBadge] =>
	REGISTRATION_BADGE_KEYS[badge];

/** Blockers the panel explains as text (verification has its own actions). */
export const otherRegistrationBlockers = (
	status: ChannelRegistrationStatus | null | undefined,
): string[] =>
	(status?.blockers ?? []).filter(
		(blocker) => blocker !== "verification_required",
	);

// ── Error code → i18n key ───────────────────────────────────────────────────

/**
 * Every route-level and Meta-mapped code from the CONTRACT, with its message
 * key relative to `settings.channel.registration`. Unknown codes fall back to
 * the generic "Registration failed" message (metaCode/fbtraceId shown).
 */
export const REGISTRATION_ERROR_KEYS = {
	invalid_request: "errors.invalidRequest",
	unauthenticated: "errors.unauthenticated",
	forbidden: "errors.forbidden",
	channel_not_found: "errors.channelNotFound",
	channel_not_registrable: "errors.channelNotRegistrable",
	meta_access_token_missing: "errors.metaAccessTokenMissing",
	coexistence_number_skip_register: "errors.coexistenceNumberSkipRegister",
	verification_required: "errors.verificationRequired",
	display_name_unavailable: "errors.displayNameUnavailable",
	waba_review_not_approved: "errors.wabaReviewNotApproved",
	registration_budget_exhausted: "errors.registrationBudgetExhausted",
	registration_ledger_unavailable: "errors.registrationLedgerUnavailable",
	registration_status_failed: "errors.registrationStatusFailed",
	registration_action_failed: "errors.registrationActionFailed",
	pin_mismatch: "errors.pinMismatch",
	pin_attempts_locked: "errors.pinAttemptsLocked",
	pin_entered_too_quickly: "errors.pinEnteredTooQuickly",
	recently_deleted_retry_later: "errors.recentlyDeletedRetryLater",
	registration_rate_limited: "errors.registrationRateLimited",
	incomplete_deregistration: "errors.incompleteDeregistration",
	meta_temporarily_unavailable: "errors.metaTemporarilyUnavailable",
	number_in_maintenance: "errors.numberInMaintenance",
	capi_companion_linked: "errors.capiCompanionLinked",
	already_verified: "errors.alreadyVerified",
	verification_code_invalid: "errors.verificationCodeInvalid",
	account_restricted: "errors.accountRestricted",
	migration_not_supported: "errors.migrationNotSupported",
	meta_permission_denied: "errors.metaPermissionDenied",
	meta_token_invalid: "errors.metaTokenInvalid",
	meta_invalid_request: "errors.metaInvalidRequest",
	registration_failed: "errors.registrationFailed",
} as const;

export type KnownRegistrationErrorCode = keyof typeof REGISTRATION_ERROR_KEYS;

export type RegistrationErrorKey =
	(typeof REGISTRATION_ERROR_KEYS)[KnownRegistrationErrorCode];

export const isKnownRegistrationErrorCode = (
	code: string | null | undefined,
): code is KnownRegistrationErrorCode =>
	typeof code === "string" && Object.hasOwn(REGISTRATION_ERROR_KEYS, code);

export const registrationErrorKey = (
	code: string | null | undefined,
): RegistrationErrorKey =>
	isKnownRegistrationErrorCode(code)
		? REGISTRATION_ERROR_KEYS[code]
		: REGISTRATION_ERROR_KEYS.registration_failed;

/** "Try again in …" hint: minutes below one hour, otherwise whole hours. */
export const retryAfterDisplay = (
	retryAfterSec: number | null | undefined,
): { readonly unit: "minutes" | "hours"; readonly value: number } | null => {
	if (!isFiniteNumber(retryAfterSec) || retryAfterSec <= 0) return null;
	if (retryAfterSec < 3600) {
		return {
			unit: "minutes",
			value: Math.max(1, Math.ceil(retryAfterSec / 60)),
		};
	}
	return { unit: "hours", value: Math.ceil(retryAfterSec / 3600) };
};

// ── Attempts ────────────────────────────────────────────────────────────────

/** `max(0, localCap - used72h)`; `null` when the route reported no attempts. */
export const remainingRegistrationAttempts = (
	attempts: ChannelRegistrationAttempts | null | undefined,
): number | null => {
	if (!attempts) return null;
	if (!isFiniteNumber(attempts.used72h) || !isFiniteNumber(attempts.localCap)) {
		return null;
	}
	return Math.max(0, attempts.localCap - attempts.used72h);
};

// ── Import outcome (welcome wizard / import routes) ─────────────────────────

export type ImportRegistrationOutcomeKey =
	| "registered"
	| "alreadyRegistered"
	| "skippedCoexistence"
	| "skippedBlocked"
	| "skippedBudgetExhausted"
	| "skippedTokenMissing"
	| "skippedNotRegistrable"
	| "skippedNotImported"
	| "skipped"
	| "failed";

const SKIP_REASON_KEYS = {
	coexistence: "skippedCoexistence",
	blocked: "skippedBlocked",
	budget_exhausted: "skippedBudgetExhausted",
	token_missing: "skippedTokenMissing",
	not_registrable: "skippedNotRegistrable",
	not_imported: "skippedNotImported",
} as const satisfies Record<
	ImportRegistrationSkipReason,
	ImportRegistrationOutcomeKey
>;

/** Message key relative to `welcome.registration.outcome`. */
export const importRegistrationOutcomeKey = (
	outcome: ImportRegistrationOutcome,
): ImportRegistrationOutcomeKey => {
	switch (outcome.status) {
		case "registered":
			return "registered";
		case "already_registered":
			return "alreadyRegistered";
		case "skipped":
			return outcome.reason ? SKIP_REASON_KEYS[outcome.reason] : "skipped";
		default:
			return "failed";
	}
};

export const importRegistrationOutcomeTone = (
	outcome: ImportRegistrationOutcome,
): "success" | "warning" | "error" => {
	if (outcome.status === "failed") return "error";
	if (
		outcome.status === "registered" ||
		outcome.status === "already_registered" ||
		(outcome.status === "skipped" && outcome.reason === "coexistence")
	) {
		return "success";
	}
	return "warning";
};

// ── Inputs and eligibility ──────────────────────────────────────────────────

/** Keeps at most six digits (the two-step PIN is exactly six digits). */
export const sanitizePinInput = (value: string): string =>
	value.replace(/\D/g, "").slice(0, 6);

export const isValidRegistrationPin = (value: string): boolean =>
	/^\d{6}$/.test(value);

/** Mirrors the route: strip spaces and hyphens, then `^\d{4,8}$`. */
export const normalizeVerificationCode = (value: string): string =>
	value.replace(/[\s-]/g, "");

export const isValidVerificationCode = (value: string): boolean =>
	/^\d{4,8}$/.test(normalizeVerificationCode(value));

/** Only Cloud API channels with a numeric Meta phone-number id can register. */
export const isRegistrableChannel = (channel: {
	readonly provider?: string | null;
	readonly phoneNumberId?: string | null;
}): boolean =>
	channel.provider === "meta_whatsapp_cloud" &&
	typeof channel.phoneNumberId === "string" &&
	/^\d+$/.test(channel.phoneNumberId);

/**
 * Meta send errors that mean "this number is not registered on the Cloud
 * API" (133010 account not registered, 131045 incorrect certificate). Matches
 * whole numeric tokens only.
 */
export const sendFailureRegistrationCode = (
	message: string | null | undefined,
): "133010" | "131045" | null => {
	if (!message) return null;
	const match = /(?:^|\D)(133010|131045)(?:\D|$)/.exec(message);
	return match ? (match[1] as "133010" | "131045") : null;
};
