// SERVER-ONLY (BORD-1133). Never import this module from a client component:
// it resolves access tokens and the workspace two-step PIN. The UI talks to
// /api/settings/channels/[channelId]/registration over HTTP instead.
//
// SECURITY INVARIANT (do not weaken): the access token and the two-step PIN
// never appear in a response body, an error `detail`, the attempt ledger, a
// log line or a captureException call. `detail` carries only Meta's error
// message + `error_data.details`, scrubbed of both values as defence in depth.
//
// No loops: every request makes at most ONE Meta write of each kind and never
// retries a write automatically (Meta allows 10 register calls / number / 72 h;
// the local ledger caps Switchbord at 8).
import {
	createAdminClient,
	listChannels,
	resolveOrCreateWorkspacePhonePin,
	resolveWabaManagementAccessToken,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import {
	getPhoneNumberStatus,
	getWabaReviewStatus,
	listWabaPhoneNumbers,
	type MetaPhoneNumberStatus,
	registerPhoneNumberForCloudApi,
	requestPhoneNumberVerificationCode,
	setPhoneNumberTwoStepPin,
	verifyPhoneNumberCode,
} from "@repo/whatsapp";
import {
	isMetaPhoneNumberApiErrorLike,
	mapPhoneRegistrationError,
	type PhoneRegistrationErrorMapping,
} from "@repo/whatsapp/phone-registration-errors";
import { z } from "zod";
import { formatRegistrationTarget } from "./channel-registration-view";
import { captureRegistrationFailure } from "./registration-observability";

export const PHONE_REGISTRATION_LOCAL_CAP = 8;
export const PHONE_REGISTRATION_WINDOW_HOURS = 72;
export const PHONE_REGISTRATION_ATTEMPT_STEP = "phone_registration_attempt";
export const PHONE_REGISTERED_STEP = "phone_registered";

const WINDOW_MS = PHONE_REGISTRATION_WINDOW_HOURS * 60 * 60 * 1000;
const REAL_META_ID = /^\d+$/;
const META_WHATSAPP_CLOUD = "meta_whatsapp_cloud";
const OBSERVABILITY_AREA = "meta_phone_registration";

export type PhoneRegistrationSource =
	| "settings"
	| "wizard"
	| "import"
	| "embedded_signup";

export type RegistrationBlocker =
	| "verification_required"
	| "display_name_unavailable"
	| "waba_review_not_approved";

export interface RegistrationAttempts {
	readonly used72h: number;
	readonly localCap: number;
}

/** Every value is null when Meta did not return it (unknown). */
export interface ChannelRegistrationMeta {
	readonly status: string | null;
	readonly codeVerificationStatus: string | null;
	readonly nameStatus: string | null;
	readonly newNameStatus: string | null;
	readonly platformType: string | null;
	readonly isOnBizApp: boolean | null;
	readonly accountMode: string | null;
	readonly qualityRating: string | null;
	readonly healthCanSend: string | null;
	readonly verifiedName: string | null;
	readonly displayPhoneNumber: string | null;
	readonly wabaReviewStatus: string | null;
}

export interface ChannelRegistrationState {
	readonly channelId: string;
	readonly phoneNumberId: string;
	readonly meta: ChannelRegistrationMeta;
	readonly needsRegistration: boolean;
	readonly canRegister: boolean;
	readonly blockers: readonly RegistrationBlocker[];
	readonly attempts: RegistrationAttempts;
}

/** A route-ready result: the route returns `body` with `httpStatus`. */
export interface RegistrationHttpResult {
	readonly httpStatus: number;
	readonly body: object;
	readonly targetTag?: string;
}

export type RegistrationErrorSummary = Pick<
	PhoneRegistrationErrorMapping,
	"metaCode" | "fbtraceId" | "detail" | "retryAfterSec"
> & { readonly error: string };

export type ImportRegistrationOutcome =
	| { readonly status: "registered"; readonly meta: ChannelRegistrationMeta }
	| {
			readonly status: "already_registered";
			readonly meta: ChannelRegistrationMeta;
	  }
	| {
			readonly status: "skipped";
			readonly reason:
				| "coexistence"
				| "blocked"
				| "budget_exhausted"
				| "token_missing"
				| "not_registrable"
				| "not_imported";
			readonly blockers?: readonly RegistrationBlocker[];
			readonly attempts?: RegistrationAttempts;
	  }
	| (RegistrationErrorSummary & {
			readonly status: "failed";
			readonly attempts?: RegistrationAttempts;
	  });

export type GuardedRegisterResult =
	| {
			readonly kind: "registered" | "already_registered" | "coexistence";
			readonly meta: ChannelRegistrationMeta;
			readonly attempts: RegistrationAttempts;
	  }
	| {
			readonly kind: "blocked";
			readonly blockers: readonly RegistrationBlocker[];
			readonly meta: ChannelRegistrationMeta;
			readonly attempts: RegistrationAttempts;
	  }
	| {
			readonly kind: "budget_exhausted";
			readonly meta: ChannelRegistrationMeta;
			readonly attempts: RegistrationAttempts;
	  }
	| { readonly kind: "ledger_unavailable" }
	| {
			readonly kind: "meta_error";
			readonly stage: "status" | "set_pin" | "register";
			readonly mapped: PhoneRegistrationErrorMapping;
			readonly attempts?: RegistrationAttempts;
	  };

// ── Request schema (POST body) ────────────────────────────────────────────

const LANGUAGE_PATTERN = /^[A-Za-z]{2,3}([_-][A-Za-z0-9]{2,4})?$/;

/** `action` discriminated union; anything else is a 400 `invalid_request`. */
export const registrationActionSchema = z.discriminatedUnion("action", [
	z.strictObject({
		action: z.literal("register"),
		/** The operator's existing PIN: used for this one call, never stored. */
		pin: z
			.string()
			.regex(/^\d{6}$/)
			.optional(),
	}),
	z.strictObject({ action: z.literal("reset_pin_and_register") }),
	z.strictObject({
		action: z.literal("request_code"),
		codeMethod: z.enum(["SMS", "VOICE"]),
		language: z.string().regex(LANGUAGE_PATTERN).optional(),
	}),
	z.strictObject({
		action: z.literal("verify_code"),
		code: z
			.string()
			.max(32)
			.transform((value) => value.replace(/[\s-]/g, ""))
			.pipe(z.string().regex(/^\d{4,8}$/)),
	}),
]);

export type RegistrationActionRequest = z.output<
	typeof registrationActionSchema
>;

// ── Small helpers ─────────────────────────────────────────────────────────

const UNKNOWN_META: ChannelRegistrationMeta = {
	status: null,
	codeVerificationStatus: null,
	nameStatus: null,
	newNameStatus: null,
	platformType: null,
	isOnBizApp: null,
	accountMode: null,
	qualityRating: null,
	healthCanSend: null,
	verifiedName: null,
	displayPhoneNumber: null,
	wabaReviewStatus: null,
};

const toMeta = (
	status: MetaPhoneNumberStatus,
	wabaReviewStatus: string | null,
): ChannelRegistrationMeta => ({
	status: status.status,
	codeVerificationStatus: status.codeVerificationStatus,
	nameStatus: status.nameStatus,
	newNameStatus: status.newNameStatus,
	platformType: status.platformType,
	isOnBizApp: status.isOnBizApp,
	accountMode: status.accountMode,
	qualityRating: status.qualityRating,
	healthCanSend: status.healthCanSend,
	verifiedName: status.verifiedName,
	displayPhoneNumber: status.displayPhoneNumber,
	wabaReviewStatus,
});

const isConnectedCloudApi = (meta: ChannelRegistrationMeta) =>
	meta.status === "CONNECTED" && meta.platformType === "CLOUD_API";

/** Pure preflight rules (CONTRACT "GET" section). */
export const evaluateRegistrationPreflight = (
	meta: ChannelRegistrationMeta,
	attempts: RegistrationAttempts,
): Pick<
	ChannelRegistrationState,
	"needsRegistration" | "canRegister" | "blockers"
> => {
	const needsRegistration =
		!isConnectedCloudApi(meta) && meta.isOnBizApp !== true;
	const blockers: RegistrationBlocker[] = [];
	if (meta.codeVerificationStatus !== "VERIFIED") {
		blockers.push("verification_required");
	}
	if (meta.nameStatus === "NONE" || meta.nameStatus === "EXPIRED") {
		blockers.push("display_name_unavailable");
	}
	if (meta.wabaReviewStatus !== null && meta.wabaReviewStatus !== "APPROVED") {
		blockers.push("waba_review_not_approved");
	}
	return {
		needsRegistration,
		blockers,
		canRegister:
			needsRegistration &&
			blockers.length === 0 &&
			attempts.used72h < attempts.localCap,
	};
};

const attemptsOf = (used72h: number): RegistrationAttempts => ({
	used72h: Math.max(0, used72h),
	localCap: PHONE_REGISTRATION_LOCAL_CAP,
});

const errorSummary = (
	mapped: PhoneRegistrationErrorMapping,
): RegistrationErrorSummary => ({
	error: mapped.error,
	...(mapped.metaCode !== undefined ? { metaCode: mapped.metaCode } : {}),
	...(mapped.fbtraceId ? { fbtraceId: mapped.fbtraceId } : {}),
	...(mapped.detail ? { detail: mapped.detail } : {}),
	...(mapped.retryAfterSec !== undefined
		? { retryAfterSec: mapped.retryAfterSec }
		: {}),
});

const mappedErrorResult = (
	mapped: PhoneRegistrationErrorMapping,
	extra: Readonly<Record<string, unknown>> = {},
): RegistrationHttpResult => ({
	// A non-error status from the table (136024) is only meaningful for
	// request_code, which handles it before reaching this point.
	httpStatus: mapped.httpStatus >= 400 ? mapped.httpStatus : 502,
	body: { ...errorSummary(mapped), ...extra },
});

const errorResult = (
	httpStatus: number,
	error: string,
	extra: Readonly<Record<string, unknown>> = {},
): RegistrationHttpResult => ({ httpStatus, body: { error, ...extra } });

const captureMetaWriteError = (context: {
	readonly stage: string;
	readonly source: PhoneRegistrationSource;
	readonly mapped: PhoneRegistrationErrorMapping;
}) => {
	// A sanitized error, never the raw Meta error object: its `raw` body and
	// message are Meta's text, which is only forwarded via the scrubbed
	// `detail`. Codes and trace id only — never the PIN, token or a body.
	const { mapped } = context;
	const sanitized = new Error(
		`meta_phone_registration_${context.stage}_failed: ${mapped.error}${
			mapped.metaCode !== undefined ? ` (meta ${mapped.metaCode})` : ""
		}`,
	);
	sanitized.name = "MetaPhoneRegistrationError";
	captureException(sanitized, {
		area: OBSERVABILITY_AREA,
		stage: context.stage,
		source: context.source,
		error: mapped.error,
		metaCode: mapped.metaCode,
		fbtraceId: mapped.fbtraceId,
	});
};

// ── Channel + token ───────────────────────────────────────────────────────

interface RegistrableChannel {
	readonly id: string;
	readonly phoneNumberId: string;
	readonly wabaId: string | null;
}

const registrationTargetTag = (channel: RegistrableChannel): string =>
	formatRegistrationTarget(channel.phoneNumberId, channel.wabaId);

type ChannelLookup =
	| { readonly ok: true; readonly channel: RegistrableChannel }
	| {
			readonly ok: false;
			readonly reason: "not_found" | "not_registrable";
			readonly result: RegistrationHttpResult;
	  };

const resolveRegistrableChannel = async (
	workspaceId: string,
	channelId: string,
): Promise<ChannelLookup> => {
	// Workspace-scoped list: another workspace's channel is simply not found
	// (404), so its existence is never revealed.
	const channels = await listChannels(workspaceId);
	const channel = channels.find((item) => item.id === channelId);
	if (!channel) {
		return {
			ok: false,
			reason: "not_found",
			result: errorResult(404, "channel_not_found"),
		};
	}
	const phoneNumberId = channel.phoneNumberId?.trim() ?? "";
	if (
		channel.provider !== META_WHATSAPP_CLOUD ||
		!REAL_META_ID.test(phoneNumberId)
	) {
		return {
			ok: false,
			reason: "not_registrable",
			result: errorResult(409, "channel_not_registrable"),
		};
	}
	const wabaId = channel.wabaId?.trim() ?? "";
	return {
		ok: true,
		channel: {
			id: channel.id,
			phoneNumberId,
			wabaId: REAL_META_ID.test(wabaId) ? wabaId : null,
		},
	};
};

/** Resolve the persisted channel's WABA without repairing links or using a hosted env token. */
const resolveChannelToken = async (
	workspaceId: string,
	wabaId: string | null,
): Promise<string | undefined> => {
	const token = await resolveWabaManagementAccessToken(createAdminClient(), {
		workspaceId,
		wabaId,
	});
	return token?.trim() ? token.trim() : undefined;
};

type RegistrationContext =
	| {
			readonly ok: true;
			readonly channel: RegistrableChannel;
			readonly accessToken: string;
	  }
	| { readonly ok: false; readonly result: RegistrationHttpResult };

const resolveRegistrationContext = async (
	workspaceId: string,
	channelId: string,
	expectedTarget?: string,
): Promise<RegistrationContext> => {
	const lookup = await resolveRegistrableChannel(workspaceId, channelId);
	if (!lookup.ok) return { ok: false, result: lookup.result };
	if (
		expectedTarget !== undefined &&
		expectedTarget !== registrationTargetTag(lookup.channel)
	) {
		return { ok: false, result: errorResult(412, "channel_not_registrable") };
	}
	const accessToken = await resolveChannelToken(
		workspaceId,
		lookup.channel.wabaId,
	);
	if (!accessToken) {
		return { ok: false, result: errorResult(412, "meta_access_token_missing") };
	}
	return { ok: true, channel: lookup.channel, accessToken };
};

/** A stored phone id alone is configuration, not proof of WABA membership. */
const phoneBelongsToWaba = async (
	channel: RegistrableChannel,
	accessToken: string,
): Promise<boolean> => {
	if (!channel.wabaId) return false;
	const phones = await listWabaPhoneNumbers({
		wabaId: channel.wabaId,
		accessToken,
	});
	return phones.some((phone) => phone.id === channel.phoneNumberId);
};

// ── Meta reads (zero writes) ──────────────────────────────────────────────

type MetaRead =
	| { readonly ok: true; readonly meta: ChannelRegistrationMeta }
	| { readonly ok: false; readonly mapped: PhoneRegistrationErrorMapping };

/** A failed WABA-review read (or no WABA id) is "unknown", never a blocker. */
const readWabaReviewStatus = async (
	wabaId: string | null | undefined,
	accessToken: string,
): Promise<string | null> => {
	if (!wabaId || !REAL_META_ID.test(wabaId)) return null;
	try {
		const review = await getWabaReviewStatus({ wabaId, accessToken });
		return review.accountReviewStatus;
	} catch {
		return null;
	}
};

const readRegistrationMeta = async (input: {
	readonly phoneNumberId: string;
	readonly wabaId?: string | null;
	readonly accessToken: string;
	readonly redact: readonly (string | undefined)[];
	/** Reuse an already-read WABA review status instead of reading it again. */
	readonly wabaReviewStatus?: string | null;
}): Promise<MetaRead> => {
	let status: MetaPhoneNumberStatus;
	try {
		status = await getPhoneNumberStatus({
			phoneNumberId: input.phoneNumberId,
			accessToken: input.accessToken,
		});
	} catch (error) {
		if (!isMetaPhoneNumberApiErrorLike(error)) throw error;
		return {
			ok: false,
			mapped: mapPhoneRegistrationError(error, { redact: input.redact }),
		};
	}
	const wabaReviewStatus =
		input.wabaReviewStatus !== undefined
			? input.wabaReviewStatus
			: await readWabaReviewStatus(input.wabaId, input.accessToken);
	return { ok: true, meta: toMeta(status, wabaReviewStatus) };
};

// ── Attempt ledger (public.audit_logs) ──────────────────────────────────
// audit_logs is server-owned for writes (BORD-1085). Client-writable onboarding
// telemetry must never be trusted for the budget. Scope by workspace, action,
// entity and phone resource_id, windowed on created_at. Rows marked
// `budget_exhausted` (lost a
// race) or `aborted` (no Meta call was made) are not counted. Count/insert
// errors FAIL CLOSED; a failed settle update is swallowed. Never the PIN or
// token in metadata.

interface LedgerResult {
	readonly data?: unknown;
	readonly count?: number | null;
	readonly error?: { readonly message?: string } | null;
}

interface LedgerFilterBuilder extends PromiseLike<LedgerResult> {
	eq(column: string, value: string | number): LedgerFilterBuilder;
	neq(column: string, value: string): LedgerFilterBuilder;
	gte(column: string, value: string): LedgerFilterBuilder;
}

interface LedgerInsertBuilder extends PromiseLike<LedgerResult> {
	select(columns: string): { single(): PromiseLike<LedgerResult> };
}

interface LedgerTable {
	select(
		columns: string,
		options?: { readonly count?: "exact"; readonly head?: boolean },
	): LedgerFilterBuilder;
	insert(row: Readonly<Record<string, unknown>>): LedgerInsertBuilder;
	update(values: Readonly<Record<string, unknown>>): LedgerFilterBuilder;
}

interface LedgerClient {
	from(table: "audit_logs"): LedgerTable;
}

class LedgerUnavailableError extends Error {
	constructor() {
		super("registration_ledger_unavailable");
		this.name = "LedgerUnavailableError";
	}
}

type AttemptOutcome =
	| "pending"
	| "success"
	| "error"
	| "budget_exhausted"
	| "aborted";

interface AttemptMetadata {
	readonly phoneNumberId: string;
	readonly channelId?: string;
	readonly action: "register" | "reset_pin_and_register";
	readonly source: PhoneRegistrationSource;
	readonly outcome: AttemptOutcome;
	readonly stage?: "set_pin" | "register";
	readonly metaCode?: number;
	readonly fbtraceId?: string;
}

const ledgerTable = (): LedgerTable =>
	(createAdminClient() as unknown as LedgerClient).from("audit_logs");

const countAttempts = async (input: {
	readonly workspaceId: string;
	readonly phoneNumberId: string;
}): Promise<number> => {
	const since = new Date(Date.now() - WINDOW_MS).toISOString();
	let result: LedgerResult;
	try {
		result = await ledgerTable()
			.select("id", { count: "exact", head: true })
			.eq("workspace_id", input.workspaceId)
			.eq("action", PHONE_REGISTRATION_ATTEMPT_STEP)
			.eq("entity_type", "whatsapp_phone_number")
			.eq("resource_id", input.phoneNumberId)
			.gte("created_at", since)
			.neq("metadata->>outcome", "budget_exhausted")
			.neq("metadata->>outcome", "aborted");
	} catch {
		throw new LedgerUnavailableError();
	}
	if (result.error || typeof result.count !== "number") {
		throw new LedgerUnavailableError();
	}
	return result.count;
};

const insertAttempt = async (input: {
	readonly workspaceId: string;
	readonly userId: string;
	readonly metadata: AttemptMetadata;
}): Promise<number> => {
	let result: LedgerResult;
	try {
		result = await ledgerTable()
			.insert({
				workspace_id: input.workspaceId,
				actor_user_id: input.userId,
				actor_type: "operator",
				action: PHONE_REGISTRATION_ATTEMPT_STEP,
				entity_type: "whatsapp_phone_number",
				resource_id: input.metadata.phoneNumberId,
				metadata: input.metadata,
			})
			.select("id")
			.single();
	} catch {
		throw new LedgerUnavailableError();
	}
	const id = (result.data as { readonly id?: unknown } | null | undefined)?.id;
	if (
		result.error ||
		typeof id !== "number" ||
		!Number.isSafeInteger(id) ||
		id < 1
	) {
		throw new LedgerUnavailableError();
	}
	return id;
};

/** Best-effort: a failed settle never changes the request outcome. */
const settleAttempt = async (input: {
	readonly workspaceId: string;
	readonly rowId: number;
	readonly metadata: AttemptMetadata;
}): Promise<void> => {
	try {
		await ledgerTable()
			.update({ metadata: input.metadata })
			.eq("id", input.rowId)
			.eq("workspace_id", input.workspaceId);
	} catch {
		// Swallowed by design (CONTRACT: a failed post-call update is swallowed).
	}
};

const recordPhoneRegistered = async (input: {
	readonly workspaceId: string;
	readonly userId: string;
	readonly phoneNumberId: string;
	readonly channelId?: string;
	readonly source: PhoneRegistrationSource;
}): Promise<void> => {
	try {
		await ledgerTable().insert({
			workspace_id: input.workspaceId,
			actor_user_id: input.userId,
			actor_type: "operator",
			action: PHONE_REGISTERED_STEP,
			entity_type: "whatsapp_phone_number",
			resource_id: input.phoneNumberId,
			metadata: {
				phoneNumberId: input.phoneNumberId,
				...(input.channelId ? { channelId: input.channelId } : {}),
				source: input.source,
			},
		});
	} catch {
		// Telemetry only.
	}
};

// ── Guarded register (one /register per request, never retried) ───────────

export interface GuardedRegisterInput {
	readonly workspaceId: string;
	readonly userId: string;
	readonly phoneNumberId: string;
	readonly wabaId?: string | null;
	readonly channelId?: string | null;
	/** Explicit token: the channel's slot token, or the Embedded Signup token. */
	readonly accessToken: string;
	readonly source: PhoneRegistrationSource;
	readonly action?: "register" | "reset_pin_and_register";
	/** Operator-supplied existing PIN (`register` only): used once, never stored. */
	readonly operatorPin?: string;
}

/**
 * preflight reads → ledger count → CONNECTED / coexistence / blockers / budget
 * → ledger insert (BEFORE any Meta write) → re-count → PIN → [POST /{id} {pin}]
 * → POST /{id}/register ×1 → settle ledger → status re-read.
 */
export const registerPhoneNumberGuarded = async (
	input: GuardedRegisterInput,
): Promise<GuardedRegisterResult> => {
	const action = input.action ?? "register";
	const channelId = input.channelId?.trim() || undefined;
	const operatorPin = action === "register" ? input.operatorPin : undefined;
	const scope = {
		workspaceId: input.workspaceId,
		phoneNumberId: input.phoneNumberId,
	};

	const preflight = await readRegistrationMeta({
		phoneNumberId: input.phoneNumberId,
		wabaId: input.wabaId,
		accessToken: input.accessToken,
		redact: [input.accessToken, operatorPin],
	});
	if (!preflight.ok) {
		return { kind: "meta_error", stage: "status", mapped: preflight.mapped };
	}
	const meta = preflight.meta;

	let used: number;
	try {
		used = await countAttempts(scope);
	} catch {
		return { kind: "ledger_unavailable" };
	}
	const attempts = attemptsOf(used);
	const { blockers } = evaluateRegistrationPreflight(meta, attempts);

	if (isConnectedCloudApi(meta)) {
		return { kind: "already_registered", meta, attempts };
	}
	if (meta.isOnBizApp === true) {
		return { kind: "coexistence", meta, attempts };
	}
	if (blockers.length > 0) {
		return { kind: "blocked", blockers, meta, attempts };
	}
	if (used >= PHONE_REGISTRATION_LOCAL_CAP) {
		return { kind: "budget_exhausted", meta, attempts };
	}

	const pending: AttemptMetadata = {
		phoneNumberId: input.phoneNumberId,
		...(channelId ? { channelId } : {}),
		action,
		source: input.source,
		outcome: "pending",
	};
	let rowId: number;
	try {
		rowId = await insertAttempt({
			workspaceId: input.workspaceId,
			userId: input.userId,
			metadata: pending,
		});
	} catch {
		return { kind: "ledger_unavailable" };
	}
	const settle = (patch: Partial<AttemptMetadata>) =>
		settleAttempt({
			workspaceId: input.workspaceId,
			rowId,
			metadata: { ...pending, ...patch },
		});

	// Re-count with our own row included: a concurrent request may have taken
	// the last slot between the count and the insert.
	let usedAfter: number;
	try {
		usedAfter = await countAttempts(scope);
	} catch {
		await settle({ outcome: "aborted" });
		return { kind: "ledger_unavailable" };
	}
	if (usedAfter > PHONE_REGISTRATION_LOCAL_CAP) {
		await settle({ outcome: "budget_exhausted" });
		return {
			kind: "budget_exhausted",
			meta,
			attempts: attemptsOf(usedAfter - 1),
		};
	}
	const attemptsAfter = attemptsOf(usedAfter);

	let pin: string;
	try {
		pin =
			operatorPin ??
			(
				await resolveOrCreateWorkspacePhonePin({
					workspaceId: input.workspaceId,
					actorUserId: input.userId,
				})
			).pin;
	} catch (error) {
		await settle({ outcome: "aborted" });
		throw error;
	}
	const redact = [input.accessToken, pin];

	const failWrite = async (
		stage: "set_pin" | "register",
		error: unknown,
	): Promise<GuardedRegisterResult> => {
		if (!isMetaPhoneNumberApiErrorLike(error)) {
			// The request may have reached Meta: count it, then surface (no retry).
			await settle({ outcome: "error", stage });
			throw error;
		}
		const mapped = mapPhoneRegistrationError(error, { redact });
		await settle({
			outcome: "error",
			stage,
			...(mapped.metaCode !== undefined ? { metaCode: mapped.metaCode } : {}),
			...(mapped.fbtraceId ? { fbtraceId: mapped.fbtraceId } : {}),
		});
		captureMetaWriteError({ stage, source: input.source, mapped });
		return { kind: "meta_error", stage, mapped, attempts: attemptsAfter };
	};

	if (action === "reset_pin_and_register") {
		try {
			await setPhoneNumberTwoStepPin({
				phoneNumberId: input.phoneNumberId,
				accessToken: input.accessToken,
				pin,
			});
		} catch (error) {
			return failWrite("set_pin", error);
		}
	}

	try {
		await registerPhoneNumberForCloudApi({
			phoneNumberId: input.phoneNumberId,
			accessToken: input.accessToken,
			pin,
		});
	} catch (error) {
		return failWrite("register", error);
	}

	await settle({ outcome: "success" });
	await recordPhoneRegistered({
		workspaceId: input.workspaceId,
		userId: input.userId,
		phoneNumberId: input.phoneNumberId,
		channelId,
		source: input.source,
	});

	let after = meta;
	try {
		const reread = await readRegistrationMeta({
			phoneNumberId: input.phoneNumberId,
			accessToken: input.accessToken,
			redact,
			wabaReviewStatus: meta.wabaReviewStatus,
		});
		if (reread.ok) after = reread.meta;
	} catch {
		// The register succeeded; a failed re-read keeps the preflight snapshot.
	}
	return { kind: "registered", meta: after, attempts: attemptsAfter };
};

const guardedResultToHttp = (
	result: GuardedRegisterResult,
): RegistrationHttpResult => {
	switch (result.kind) {
		case "registered":
		case "already_registered":
			return {
				httpStatus: 200,
				body: {
					registered: true,
					alreadyRegistered: result.kind === "already_registered",
					meta: result.meta,
					attempts: result.attempts,
				},
			};
		case "coexistence":
			return errorResult(409, "coexistence_number_skip_register", {
				attempts: result.attempts,
			});
		case "blocked":
			return errorResult(409, result.blockers[0] ?? "verification_required", {
				blockers: result.blockers,
				attempts: result.attempts,
			});
		case "budget_exhausted":
			return errorResult(429, "registration_budget_exhausted", {
				attempts: result.attempts,
			});
		case "ledger_unavailable":
			return errorResult(503, "registration_ledger_unavailable");
		case "meta_error":
			return mappedErrorResult(
				result.mapped,
				result.attempts ? { attempts: result.attempts } : {},
			);
	}
};

// ── Route entry points ────────────────────────────────────────────────────

/** GET: Meta status + preflight + local budget. ZERO writes (Meta or DB). */
export const readChannelRegistrationState = async (input: {
	readonly workspaceId: string;
	readonly channelId: string;
}): Promise<RegistrationHttpResult> => {
	const context = await resolveRegistrationContext(
		input.workspaceId,
		input.channelId,
	);
	if (!context.ok) return context.result;
	const { channel, accessToken } = context;

	const read = await readRegistrationMeta({
		phoneNumberId: channel.phoneNumberId,
		wabaId: channel.wabaId,
		accessToken,
		redact: [accessToken],
	});
	if (!read.ok) return mappedErrorResult(read.mapped);

	let used: number;
	try {
		used = await countAttempts({
			workspaceId: input.workspaceId,
			phoneNumberId: channel.phoneNumberId,
		});
	} catch {
		return errorResult(503, "registration_ledger_unavailable");
	}
	const attempts = attemptsOf(used);
	const state: ChannelRegistrationState = {
		channelId: channel.id,
		phoneNumberId: channel.phoneNumberId,
		meta: read.meta,
		...evaluateRegistrationPreflight(read.meta, attempts),
		attempts,
	};
	return {
		httpStatus: 200,
		body: state,
		targetTag: registrationTargetTag(channel),
	};
};

const requestCode = async (input: {
	readonly channel: RegistrableChannel;
	readonly accessToken: string;
	readonly codeMethod: "SMS" | "VOICE";
	readonly language?: string;
	readonly source: PhoneRegistrationSource;
}): Promise<RegistrationHttpResult> => {
	const redact = [input.accessToken];
	const read = await readRegistrationMeta({
		phoneNumberId: input.channel.phoneNumberId,
		accessToken: input.accessToken,
		redact,
		wabaReviewStatus: null,
	});
	if (!read.ok) return mappedErrorResult(read.mapped);
	if (read.meta.codeVerificationStatus === "VERIFIED") {
		return { httpStatus: 200, body: { alreadyVerified: true } };
	}
	try {
		await requestPhoneNumberVerificationCode({
			phoneNumberId: input.channel.phoneNumberId,
			accessToken: input.accessToken,
			codeMethod: input.codeMethod,
			language: input.language,
		});
	} catch (error) {
		if (!isMetaPhoneNumberApiErrorLike(error)) throw error;
		const mapped = mapPhoneRegistrationError(error, { redact });
		if (mapped.error === "already_verified") {
			return { httpStatus: 200, body: { alreadyVerified: true } };
		}
		captureMetaWriteError({
			stage: "request_code",
			source: input.source,
			mapped,
		});
		return mappedErrorResult(mapped);
	}
	return { httpStatus: 200, body: { codeRequested: true } };
};

const verifyCode = async (input: {
	readonly channel: RegistrableChannel;
	readonly accessToken: string;
	readonly code: string;
	readonly source: PhoneRegistrationSource;
}): Promise<RegistrationHttpResult> => {
	const redact = [input.accessToken, input.code];
	try {
		await verifyPhoneNumberCode({
			phoneNumberId: input.channel.phoneNumberId,
			accessToken: input.accessToken,
			code: input.code,
		});
	} catch (error) {
		if (!isMetaPhoneNumberApiErrorLike(error)) throw error;
		const mapped = mapPhoneRegistrationError(error, { redact });
		captureMetaWriteError({
			stage: "verify_code",
			source: input.source,
			mapped,
		});
		return mappedErrorResult(mapped);
	}
	let meta = UNKNOWN_META;
	try {
		const read = await readRegistrationMeta({
			phoneNumberId: input.channel.phoneNumberId,
			wabaId: input.channel.wabaId,
			accessToken: input.accessToken,
			redact,
		});
		if (read.ok) meta = read.meta;
	} catch {
		// Verified; the status snapshot is best-effort.
	}
	return { httpStatus: 200, body: { verified: true, meta } };
};

/** POST: one operator action. Auth + body validation happen in the route. */
export const runChannelRegistrationAction = async (input: {
	readonly workspaceId: string;
	readonly userId: string;
	readonly channelId: string;
	readonly request: RegistrationActionRequest;
	readonly expectedTarget: string;
	readonly source?: PhoneRegistrationSource;
}): Promise<RegistrationHttpResult> => {
	const source = input.source ?? "settings";
	const context = await resolveRegistrationContext(
		input.workspaceId,
		input.channelId,
		input.expectedTarget,
	);
	if (!context.ok) return context.result;
	const { channel, accessToken } = context;
	const request = input.request;
	if (!(await phoneBelongsToWaba(channel, accessToken))) {
		return errorResult(409, "channel_not_registrable");
	}

	switch (request.action) {
		case "register":
		case "reset_pin_and_register":
			return guardedResultToHttp(
				await registerPhoneNumberGuarded({
					workspaceId: input.workspaceId,
					userId: input.userId,
					phoneNumberId: channel.phoneNumberId,
					wabaId: channel.wabaId,
					channelId: channel.id,
					accessToken,
					source,
					action: request.action,
					operatorPin: request.action === "register" ? request.pin : undefined,
				}),
			);
		case "request_code":
			return requestCode({
				channel,
				accessToken,
				codeMethod: request.codeMethod,
				language: request.language,
				source,
			});
		case "verify_code":
			return verifyCode({ channel, accessToken, code: request.code, source });
	}
};

// ── Import paths (advisory; never fail the save) ──────────────────────────

const toImportOutcome = (
	result: GuardedRegisterResult,
): ImportRegistrationOutcome => {
	switch (result.kind) {
		case "registered":
			return { status: "registered", meta: result.meta };
		case "already_registered":
			return { status: "already_registered", meta: result.meta };
		case "coexistence":
			return {
				status: "skipped",
				reason: "coexistence",
				attempts: result.attempts,
			};
		case "blocked":
			return {
				status: "skipped",
				reason: "blocked",
				blockers: result.blockers,
				attempts: result.attempts,
			};
		case "budget_exhausted":
			return {
				status: "skipped",
				reason: "budget_exhausted",
				attempts: result.attempts,
			};
		case "ledger_unavailable":
			return { status: "failed", error: "registration_ledger_unavailable" };
		case "meta_error":
			return {
				status: "failed",
				...errorSummary(result.mapped),
				...(result.attempts ? { attempts: result.attempts } : {}),
			};
	}
};

/**
 * Best-effort auto-register after a manual import / wizard save: exactly the
 * guarded `register` path, at most once per call. Never throws: any failure
 * becomes `{ status: "failed", error: "registration_action_failed" }`.
 */
export const autoRegisterChannel = async (input: {
	readonly workspaceId: string;
	readonly userId: string;
	readonly channelId: string | null | undefined;
	readonly source: "wizard" | "import";
	readonly expectedTarget: string;
}): Promise<ImportRegistrationOutcome> => {
	try {
		const channelId = input.channelId?.trim();
		if (!channelId) return { status: "skipped", reason: "not_registrable" };
		const lookup = await resolveRegistrableChannel(
			input.workspaceId,
			channelId,
		);
		if (
			!lookup.ok ||
			registrationTargetTag(lookup.channel) !== input.expectedTarget
		) {
			return { status: "skipped", reason: "not_registrable" };
		}
		const accessToken = await resolveChannelToken(
			input.workspaceId,
			lookup.channel.wabaId,
		);
		if (!accessToken) return { status: "skipped", reason: "token_missing" };
		if (!(await phoneBelongsToWaba(lookup.channel, accessToken))) {
			return { status: "skipped", reason: "not_registrable" };
		}
		return toImportOutcome(
			await registerPhoneNumberGuarded({
				workspaceId: input.workspaceId,
				userId: input.userId,
				phoneNumberId: lookup.channel.phoneNumberId,
				wabaId: lookup.channel.wabaId,
				channelId: lookup.channel.id,
				accessToken,
				source: input.source,
				action: "register",
			}),
		);
	} catch {
		captureRegistrationFailure("auto_register", input.source);
		return { status: "failed", error: "registration_action_failed" };
	}
};

// ── Embedded Signup ───────────────────────────────────────────────────────

export interface EmbeddedSignupRegistration {
	/** Registered now, already CONNECTED on Cloud API, or a coexistence number. */
	readonly phoneRegistered: boolean;
	readonly registrationError?: RegistrationErrorSummary;
}

/**
 * Embedded Signup: the same guarded register with the freshly exchanged
 * business token passed explicitly (the channel does not exist yet). Call it
 * AFTER subscribed_apps. Never throws; failures stay non-fatal.
 */
export const registerEmbeddedSignupPhone = async (input: {
	readonly workspaceId: string;
	readonly userId: string;
	readonly phoneNumberId: string;
	readonly wabaId: string;
	readonly accessToken: string;
}): Promise<EmbeddedSignupRegistration> => {
	try {
		const result = await registerPhoneNumberGuarded({
			...input,
			source: "embedded_signup",
			action: "register",
		});
		switch (result.kind) {
			case "registered":
			case "already_registered":
			case "coexistence":
				return { phoneRegistered: true };
			case "blocked":
				return {
					phoneRegistered: false,
					registrationError: {
						error: result.blockers[0] ?? "verification_required",
					},
				};
			case "budget_exhausted":
				return {
					phoneRegistered: false,
					registrationError: { error: "registration_budget_exhausted" },
				};
			case "ledger_unavailable":
				return {
					phoneRegistered: false,
					registrationError: { error: "registration_ledger_unavailable" },
				};
			case "meta_error":
				return {
					phoneRegistered: false,
					registrationError: errorSummary(result.mapped),
				};
		}
	} catch {
		captureRegistrationFailure("embedded_signup_register", "embedded_signup");
		return {
			phoneRegistered: false,
			registrationError: { error: "registration_action_failed" },
		};
	}
};
