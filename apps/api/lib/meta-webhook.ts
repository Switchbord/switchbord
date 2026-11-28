import {
	createHash,
	createHmac,
	randomUUID,
	timingSafeEqual,
} from "node:crypto";
import {
	isSingleTenantSelfHosted,
	listActiveWorkspacesOwningWabas,
	lookupPinnedPhoneRouting,
	lookupWorkspaceByPhoneNumberId,
	lookupWorkspaceByWabaId,
	OUTBOX_PRIORITY,
	queueOutboxJob,
	recordWebhookEvent,
	resolveDeploymentMode,
	resolveWorkspaceByVerifyToken,
	resolveWorkspaceSecret,
} from "@repo/database";
import { keys } from "@repo/database/keys";
import { secureWebhook } from "@repo/security";
import {
	summarizeWebhookEnvelope,
	webhookEnvelopeSchema,
} from "@repo/whatsapp";
import { NextResponse } from "next/server";
import { toJson } from "@/lib/json";

const isSelfHosted = () => keys().SELF_HOSTED === "true";

/**
 * BORD-1093 (MSG-15): `META_WEBHOOK_ARCJET_EXEMPT_SIGNED=true` changes the
 * Arcjet decision, never the HMAC verification (that still runs in ingest):
 *   - signature verifies against the platform-owned Meta app secret (env
 *     `WEBHOOK_SIGNATURE_SECRET`, checked before any DB/Vault call): genuine
 *     Meta delivery, Arcjet skipped;
 *   - other well-formed `sha256=<64 hex>` signature (tenant-configured app
 *     secret, or forged): Arcjet "tenant_signed" profile, a higher but bounded
 *     window, before any lookup; if the tenant HMAC then fails, the default
 *     window too, before anything is stored;
 *   - missing or malformed signature: default Arcjet rule first (unchanged).
 * Default off = default Arcjet rule first for every request (current
 * behaviour).
 */
const isArcjetSignedExemptionEnabled = () =>
	["1", "true", "on", "yes"].includes(
		(process.env.META_WEBHOOK_ARCJET_EXEMPT_SIGNED ?? "").trim().toLowerCase(),
	);

const readSignatureHeader = (request: Request) =>
	request.headers.get("x-hub-signature-256") ??
	request.headers.get("x-meta-signature");

const WELL_FORMED_SIGNATURE = /^sha256=[0-9a-f]{64}$/;

/** The signature header, only when it has Meta's exact `sha256=<hex>` shape. */
const readWellFormedSignature = (request: Request): string | null => {
	const header = readSignatureHeader(request);
	return header && WELL_FORMED_SIGNATURE.test(header) ? header : null;
};

/**
 * Platform-owned Meta app secret: env only, never a tenant-editable setting
 * (tenants paste their own app secret into Vault, see provider secrets).
 */
const isSignedWithPlatformSecret = (rawBody: string, signature: string) => {
	const platformSecret = process.env.WEBHOOK_SIGNATURE_SECRET;
	return (
		Boolean(platformSecret) &&
		isMetaSignatureValid(rawBody, signature, platformSecret)
	);
};

/** Arcjet decision as the routes have always surfaced it (429 on deny). */
const runArcjetWebhookGuard = async (
	request: Request,
	rawBody: string,
	profile: "default" | "tenant_signed" = "default",
): Promise<Response | null> => {
	try {
		await secureWebhook(
			request,
			profile === "default" ? { body: rawBody } : { body: rawBody, profile },
		);
		return null;
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "Webhook access denied";
		return NextResponse.json({ error: message }, { status: 429 });
	}
};

/**
 * Shared POST handler for /webhooks/meta and /webhooks/whatsapp.
 *
 * BORD-587: the body is read once and handed to both Arcjet's sensitiveInfo
 * rule and signature verification to avoid "Body already read".
 */
export const handleMetaWebhookPost = async (
	request: Request,
	source: "meta" | "whatsapp",
) => {
	const rawBody = await request.text();
	const workspaceId = new URL(request.url).searchParams.get("w") ?? undefined;

	if (isArcjetSignedExemptionEnabled()) {
		const signature = readWellFormedSignature(request);
		if (signature && isSignedWithPlatformSecret(rawBody, signature)) {
			return ingestMetaWebhook(request, source, workspaceId, { rawBody });
		}
		if (signature) {
			const denied = await runArcjetWebhookGuard(
				request,
				rawBody,
				"tenant_signed",
			);
			if (denied) {
				return denied;
			}
			return ingestMetaWebhook(request, source, workspaceId, {
				rawBody,
				unverifiedSignatureGuard: () =>
					runArcjetWebhookGuard(request, rawBody, "default"),
			});
		}
	}

	const denied = await runArcjetWebhookGuard(request, rawBody);
	if (denied) {
		return denied;
	}
	return ingestMetaWebhook(request, source, workspaceId, { rawBody });
};

const toBuffer = (value: string) => Buffer.from(value, "utf8");

type MetaWebhookChange = {
	readonly field?: unknown;
	readonly value?: {
		readonly metadata?: { readonly phone_number_id?: string };
		readonly waba_info?: { readonly waba_id?: unknown };
	};
};

type MetaWebhookEntry = {
	readonly id?: unknown;
	readonly changes?: readonly MetaWebhookChange[];
};

const extractWebhookEntries = (
	payload: unknown,
): readonly MetaWebhookEntry[] => {
	const entries = (payload as { readonly entry?: unknown })?.entry;
	return Array.isArray(entries) ? (entries as MetaWebhookEntry[]) : [];
};

const uniqueStrings = (values: readonly (string | undefined)[]) =>
	Array.from(
		new Set(values.filter((value): value is string => Boolean(value))),
	);

// BORD-575: Extract a single phone_number_id only when the payload is
// unambiguous. Meta can batch multiple entries/changes; using entry[0]/change[0]
// for the whole delivery can verify/store an event under the wrong channel.
const extractUnambiguousPhoneNumberId = (
	payload: unknown,
): string | undefined => {
	try {
		const ids = uniqueStrings(
			extractWebhookEntries(payload).flatMap((entry) =>
				(entry.changes ?? []).map(
					(change) => change.value?.metadata?.phone_number_id,
				),
			),
		);
		return ids.length === 1 ? ids[0] : undefined;
	} catch {
		return undefined;
	}
};

const TEMPLATE_LIFECYCLE_FIELDS = new Set([
	"message_template_status_update",
	"message_template_quality_update",
	"message_template_components_update",
	"template_category_update",
	"template_correct_category_detection",
]);

const extractTemplateLifecycleWabaId = (
	payload: unknown,
): string | undefined => {
	try {
		for (const entry of extractWebhookEntries(payload)) {
			const changes = Array.isArray(entry.changes) ? entry.changes : [];
			const hasTemplateLifecycleChange = changes.some((change) => {
				if (!change || typeof change !== "object" || Array.isArray(change)) {
					return false;
				}
				return TEMPLATE_LIFECYCLE_FIELDS.has(
					String((change as { field?: unknown }).field ?? ""),
				);
			});
			const wabaId = typeof entry.id === "string" ? entry.id : undefined;
			if (hasTemplateLifecycleChange && wabaId) {
				return wabaId;
			}
		}
	} catch {
		return undefined;
	}
	return undefined;
};

// Account-level fields carry neither metadata.phone_number_id nor a template
// lifecycle change, so they used to reach storage with no routing id and fail
// closed (503, retried by Meta forever). Meta's webhook reference puts the WABA
// id in entry.id for these fields, and in value.waba_info.waba_id where present.
// On account_update MM_LITE_TERMS_SIGNED, entry.id is a business portfolio id,
// so waba_info wins; a business id never matches channels.waba_id, so a wrong
// pick fails closed. Only one WABA across the whole delivery routes.
const ACCOUNT_LEVEL_FIELDS = new Set([
	"account_update",
	"account_alerts",
	"account_review_update",
	"business_capability_update",
	"phone_number_name_update",
	"phone_number_quality_update",
]);

const accountLevelChangeWabaIds = (
	payload: unknown,
): (string | undefined)[] => {
	const ids: (string | undefined)[] = [];
	for (const entry of extractWebhookEntries(payload)) {
		const changes = Array.isArray(entry.changes) ? entry.changes : [];
		for (const change of changes) {
			if (!change || typeof change !== "object" || Array.isArray(change)) {
				continue;
			}
			if (!ACCOUNT_LEVEL_FIELDS.has(String(change.field ?? ""))) continue;
			const fromInfo = change.value?.waba_info?.waba_id;
			const id =
				typeof fromInfo === "string" && fromInfo
					? fromInfo
					: typeof entry.id === "string"
						? entry.id
						: undefined;
			ids.push(id);
		}
	}
	return ids;
};

export const extractAccountLevelWabaId = (
	payload: unknown,
): string | undefined => {
	try {
		const ids = accountLevelChangeWabaIds(payload);
		if (ids.length === 0 || ids.some((id) => !id || !/^\d+$/.test(id))) {
			return undefined;
		}
		const unique = uniqueStrings(ids);
		return unique.length === 1 ? unique[0] : undefined;
	} catch {
		return undefined;
	}
};

/**
 * WABA ids named by account_update `waba_info` in a delivery. The deployed
 * worker applies MM_LITE_TERMS_SIGNED (mm_api_enabled) and AD_ACCOUNT_LINKED
 * (mm_ad_account_id) by this waba_id alone, so ingress refuses a verified
 * delivery that names a WABA another workspace owns (template lifecycle
 * writes are already workspace-scoped). Non-numeric ids cannot match a
 * channel and are ignored. Remove with the ingress check once the worker
 * image with the workspace-scoped flip is deployed.
 */
export const MAX_ACCOUNT_UPDATE_WABAS = 25;

export const extractAccountUpdateWabaIds = (payload: unknown): string[] => {
	try {
		const ids: string[] = [];
		for (const entry of extractWebhookEntries(payload)) {
			const changes = Array.isArray(entry.changes) ? entry.changes : [];
			for (const change of changes) {
				if (!change || typeof change !== "object" || Array.isArray(change)) {
					continue;
				}
				if (String(change.field ?? "") !== "account_update") continue;
				const id = change.value?.waba_info?.waba_id;
				if (typeof id === "string" && /^\d+$/.test(id)) ids.push(id);
			}
		}
		return uniqueStrings(ids);
	} catch {
		return [];
	}
};

/**
 * ADR D-7 for API ingest (the SQS processor's step 9, with storage's pinned
 * semantics): a delivery verified with a workspace's secret may only carry
 * phone numbers of that workspace. Any workspace admin can set its own signing
 * secret, so without this a verified multi-entry batch (no unambiguous phone,
 * storage then routes by WABA only) could carry another tenant's number and
 * the worker would act on it inside the attacker's workspace.
 */
export const MAX_ROUTING_IDS = 32;

/**
 * The delivery's phone_number_ids, the WABA of every entry WITHOUT a phone id
 * (the only entries routed by WABA), and every entry id (for the size cap).
 * For an entry made only of account-level changes that carry waba_info
 * (MM_LITE_TERMS_SIGNED puts a business portfolio id in entry.id), the
 * waba_info ids are its WABAs, as for routing.
 */
export const collectDeliveryRoutingIds = (
	payload: unknown,
): {
	readonly phoneNumberIds: readonly string[];
	readonly phonelessEntryWabaIds: readonly string[];
	readonly entryIdCount: number;
	readonly malformed: boolean;
} => {
	const phoneNumberIds = new Set<string>();
	const phonelessEntryWabaIds = new Set<string>();
	const entryIds = new Set<string>();
	let malformed = false;
	for (const entry of extractWebhookEntries(payload)) {
		const entryId = typeof entry?.id === "string" ? entry.id : "";
		if (entryId) entryIds.add(entryId);
		else malformed = true;
		const changes = Array.isArray(entry?.changes) ? entry.changes : [];
		const infoWabaIds: string[] = [];
		const entryPhones = new Set<string>();
		let onlyAccountLevel = changes.length > 0;
		for (const change of changes) {
			if (!change || typeof change !== "object") continue;
			const typed = change as MetaWebhookChange;
			if (!ACCOUNT_LEVEL_FIELDS.has(String(typed.field ?? ""))) {
				onlyAccountLevel = false;
			}
			const infoWaba = typed.value?.waba_info?.waba_id;
			if (typeof infoWaba === "string" && infoWaba) infoWabaIds.push(infoWaba);
			const metadata = typed.value?.metadata;
			if (!metadata || typeof metadata !== "object") continue;
			const phone = (metadata as { readonly phone_number_id?: unknown })
				.phone_number_id;
			if (phone === undefined || phone === null) continue;
			if (typeof phone === "string" && phone) {
				entryPhones.add(phone);
			} else {
				malformed = true;
			}
		}
		for (const phone of entryPhones) phoneNumberIds.add(phone);
		if (entryPhones.size > 0) continue;
		if (onlyAccountLevel && infoWabaIds.length > 0) {
			for (const id of infoWabaIds) phonelessEntryWabaIds.add(id);
		} else if (entryId) {
			phonelessEntryWabaIds.add(entryId);
		}
	}
	return {
		phoneNumberIds: [...phoneNumberIds],
		phonelessEntryWabaIds: [...phonelessEntryWabaIds],
		entryIdCount: entryIds.size,
		malformed,
	};
};

export type DeliveryRoutingVerdict =
	| { readonly ok: true }
	| {
			readonly ok: false;
			readonly reason:
				| "malformed_routing_id"
				| "too_many_routing_ids"
				| "foreign_routing_id"
				| "unresolved_routing_id";
	  };

/**
 * The SQS processor's refusals, answered here as a retriable 503 (there:
 * kept → DLQ), with the exact rule pinned storage applies afterwards:
 *  - every phone number id: its active routing row decides; without one, the
 *    verified workspace's own active channel for it wins, even if other
 *    workspaces have one too (numbers the BORD-720 backfill left unrouted);
 *    another workspace's channel alone → foreign; no channel anywhere →
 *    unresolved (hosted; single-tenant self-hosted accepts it for discovery);
 *    a lookup error → unresolved;
 *  - the WABA of an entry WITHOUT phone ids (template or account-level
 *    changes, routed by WABA): refused when only other workspaces actively use
 *    it, a lookup error → unresolved. Entries with phone ids are judged by
 *    their phones: legacy channels often carry a stale or empty waba_id, and
 *    the worker never stores the payload's WABA (ensureChannelForSignal).
 * account_update keeps its stricter verify_waba_owner check.
 */
export const verifyDeliveryRouting = async (input: {
	readonly payload: unknown;
	readonly workspaceId: string;
	readonly routedPhoneNumberId?: string;
	readonly routedWabaId?: string;
	readonly allowUnresolved: boolean;
}): Promise<DeliveryRoutingVerdict> => {
	const { phoneNumberIds, phonelessEntryWabaIds, entryIdCount, malformed } =
		collectDeliveryRoutingIds(input.payload);
	if (malformed) return { ok: false, reason: "malformed_routing_id" };
	if (phoneNumberIds.length + entryIdCount > MAX_ROUTING_IDS) {
		return { ok: false, reason: "too_many_routing_ids" };
	}

	const phones = await Promise.all(
		phoneNumberIds.map((phoneNumberId) =>
			phoneNumberId === input.routedPhoneNumberId
				? Promise.resolve({ kind: "owned" } as const)
				: lookupPinnedPhoneRouting({
						workspaceId: input.workspaceId,
						phoneNumberId,
					}),
		),
	);
	if (phones.some((phone) => phone.kind === "foreign")) {
		return { ok: false, reason: "foreign_routing_id" };
	}
	if (
		phones.some(
			(phone) =>
				phone.kind === "error" ||
				(phone.kind === "unknown" && !input.allowUnresolved),
		)
	) {
		return { ok: false, reason: "unresolved_routing_id" };
	}

	for (const wabaId of phonelessEntryWabaIds) {
		if (wabaId === input.routedWabaId) continue;
		const owners = await listActiveWorkspacesOwningWabas([wabaId]);
		if (owners.kind === "error") {
			return { ok: false, reason: "unresolved_routing_id" };
		}
		if (
			owners.workspaceIds.length > 0 &&
			!owners.workspaceIds.includes(input.workspaceId)
		) {
			return { ok: false, reason: "foreign_routing_id" };
		}
	}
	return { ok: true };
};

const normalizeHeaders = (headers: Headers): Record<string, string> =>
	Object.fromEntries(headers.entries());

const createBodyHash = (rawBody: string) =>
	createHash("sha256").update(rawBody).digest("hex");

export const isMetaSignatureValid = (
	rawBody: string,
	signatureHeader: string | null,
	secret: string | undefined,
) => {
	if (!signatureHeader || !secret) {
		return false;
	}

	const digest = createHmac("sha256", secret).update(rawBody).digest("hex");
	const expected = `sha256=${digest}`;

	try {
		return timingSafeEqual(toBuffer(signatureHeader), toBuffer(expected));
	} catch {
		return false;
	}
};

/**
 * Meta webhook verification (GET handler).
 *
 * Multi-tenant aware: Meta sends hub.verify_token and we must find which
 * workspace owns it. Two resolution paths:
 *
 * 1. If `?w=WORKSPACE_ID` is in the callback URL, resolve that workspace's
 *    verify token directly (O(1) — preferred).
 * 2. Otherwise, scan all workspace vault entries for a matching verify token
 *    via resolveWorkspaceByVerifyToken (O(n) but handles legacy URLs).
 */
export const verifyMetaWebhookChallenge = async (request: Request) => {
	const url = new URL(request.url);
	const mode = url.searchParams.get("hub.mode");
	const token = url.searchParams.get("hub.verify_token");
	const challenge = url.searchParams.get("hub.challenge");

	if (mode !== "subscribe" || !token || !challenge) {
		return NextResponse.json(
			{ ok: false, error: "missing_parameters" },
			{ status: 400 },
		);
	}

	// Path 1: workspace ID in query param (preferred)
	const workspaceIdHint = url.searchParams.get("w");
	let configuredToken: string | undefined;

	if (workspaceIdHint) {
		configuredToken = await resolveWorkspaceSecret(
			"meta-verify-token",
			workspaceIdHint,
		);
	}

	// Path 2: scan vault by token value (fallback)
	if (!configuredToken) {
		const matchedWorkspaceId = await resolveWorkspaceByVerifyToken(token);
		if (matchedWorkspaceId) {
			configuredToken = await resolveWorkspaceSecret(
				"meta-verify-token",
				matchedWorkspaceId,
			);
		}
	}

	// Path 3: self-hosted env var fallback
	// Only allowed when SELF_HOSTED=true — prevents silent cross-tenant leakage in SaaS.
	if (!configuredToken && isSelfHosted()) {
		configuredToken = process.env.META_WEBHOOK_VERIFY_TOKEN;
	}

	if (token === configuredToken) {
		return new Response(challenge, { status: 200 });
	}

	return NextResponse.json(
		{
			ok: false,
			error: "verification_failed",
		},
		{ status: 400 },
	);
};

/**
 * Build a structured log line that Vercel's Sentry log drain will surface.
 * We deliberately don't import Sentry directly to keep this edge-safe; the
 * existing log drain already forwards console.error output. We hash the raw
 * body so an operator can correlate against Meta's resend without persisting
 * the message contents in plaintext logs.
 */
const logWebhookIngestionFailure = (params: {
	readonly source: string;
	readonly traceId: string;
	readonly requestId: string;
	readonly bodyHash: string;
	readonly bodyLength: number;
	readonly deliveryId: string | undefined;
	readonly resolvedWorkspaceId: string | undefined;
	readonly stage: string;
	readonly error: unknown;
}) => {
	const message =
		params.error instanceof Error ? params.error.message : String(params.error);
	const errorName =
		params.error instanceof Error ? params.error.name : "UnknownError";
	console.error(
		JSON.stringify({
			level: "error",
			event: "webhook.ingest.failed",
			source: params.source,
			stage: params.stage,
			trace_id: params.traceId,
			request_id: params.requestId,
			body_hash: params.bodyHash,
			body_length: params.bodyLength,
			delivery_id: params.deliveryId ?? null,
			workspace_id: params.resolvedWorkspaceId ?? null,
			error_name: errorName,
			error_message: message,
		}),
	);
};

const errorHaystack = (error: unknown) =>
	error instanceof Error
		? `${error.name}\n${error.message}\n${error.stack ?? ""}`.toLowerCase()
		: String(error).toLowerCase();

const isLikelyTransientDatabaseError = (error: unknown): boolean => {
	const haystack = errorHaystack(error);
	// Patterns observed during the 2026-05-19 Supavisor pool blow-up plus the
	// usual node-postgres / postgrest network failures we want Meta to retry on.
	return (
		haystack.includes("echeckouttimeout") ||
		haystack.includes("edbhandlerexited") ||
		haystack.includes("connection terminated") ||
		haystack.includes("connection refused") ||
		haystack.includes("connection reset") ||
		haystack.includes("connection closed") ||
		haystack.includes("connect etimedout") ||
		haystack.includes("etimedout") ||
		haystack.includes("econnreset") ||
		haystack.includes("econnrefused") ||
		haystack.includes("fetch failed") ||
		haystack.includes("network request failed") ||
		haystack.includes("timeout") ||
		haystack.includes("pool")
	);
};

const isDuplicateWebhookOutboxJobError = (error: unknown): boolean => {
	const haystack = errorHaystack(error);
	return haystack.includes("outbox_jobs_workspace_id_dedupe_key_key");
};

/**
 * Build a 503 response body that asks Meta to retry. Meta's Cloud API webhook
 * spec retries on any non-2xx with exponential backoff for ~7 days, so a 503
 * here is the durable buffer in front of our DB writes.
 */
const buildRetryResponse = (params: {
	readonly requestId: string;
	readonly traceId: string;
	readonly stage: string;
}) =>
	NextResponse.json(
		{
			accepted: false,
			reason: "ingest_temporarily_unavailable",
			stage: params.stage,
			requestId: params.requestId,
			traceId: params.traceId,
		},
		{
			status: 503,
			headers: { "retry-after": "30" },
		},
	);

export const ingestMetaWebhook = async (
	request: Request,
	source = "meta",
	workspaceId?: string,
	options?: {
		rawBody?: string;
		/**
		 * BORD-1093: called only when the HMAC does not verify, before anything
		 * is stored. A non-null Response (e.g. Arcjet 429) is returned as-is.
		 */
		unverifiedSignatureGuard?: () => Promise<Response | null>;
	},
) => {
	const requestId = randomUUID();
	const traceId = randomUUID(); // BORD-207: correlation ID for the entire pipeline
	// BORD-587: callers that also need to run Arcjet's sensitiveInfo rule read
	// the body up front and pass it via `options.rawBody`. Falling back to
	// `request.text()` keeps this function backwards-compatible with existing
	// callers/tests that pass in a fresh Request.
	const rawBody = options?.rawBody ?? (await request.text());
	const bodyHash = createBodyHash(rawBody);
	const bodyLength = rawBody.length;
	const deliveryId =
		request.headers.get("x-meta-delivery-id") ??
		request.headers.get("x-hub-delivery-id") ??
		undefined;

	let resolvedWorkspaceId: string | undefined;
	let lastStage: string = "init";

	try {
		return await ingestMetaWebhookInner({
			request,
			source,
			workspaceId,
			rawBody,
			bodyHash,
			deliveryId,
			requestId,
			traceId,
			unverifiedSignatureGuard: options?.unverifiedSignatureGuard,
			markStage: (stage, ws) => {
				lastStage = stage;
				if (ws) resolvedWorkspaceId = ws;
			},
		});
	} catch (error) {
		logWebhookIngestionFailure({
			source,
			traceId,
			requestId,
			bodyHash,
			bodyLength,
			deliveryId,
			resolvedWorkspaceId,
			stage: lastStage,
			error,
		});

		// Re-raise non-transient errors so platform error handling (Sentry, etc.)
		// gets the unmodified stack — but still surface a 503 to Meta so it
		// retries. Transient DB pool errors get a clean 503 with no rethrow.
		if (!isLikelyTransientDatabaseError(error)) {
			console.error(
				JSON.stringify({
					level: "error",
					event: "webhook.ingest.unexpected",
					trace_id: traceId,
					stage: lastStage,
					error_name: error instanceof Error ? error.name : "UnknownError",
					error_message: error instanceof Error ? error.message : String(error),
				}),
			);
		}

		return buildRetryResponse({ requestId, traceId, stage: lastStage });
	}
};

interface IngestInnerArgs {
	readonly request: Request;
	readonly source: string;
	readonly workspaceId: string | undefined;
	readonly rawBody: string;
	readonly bodyHash: string;
	readonly deliveryId: string | undefined;
	readonly requestId: string;
	readonly traceId: string;
	readonly unverifiedSignatureGuard?: () => Promise<Response | null>;
	readonly markStage: (stage: string, workspaceId?: string) => void;
}

const ingestMetaWebhookInner = async (args: IngestInnerArgs) => {
	const {
		request,
		source,
		workspaceId,
		rawBody,
		bodyHash,
		deliveryId,
		requestId,
		traceId,
		markStage,
		unverifiedSignatureGuard,
	} = args;
	const signatureHeader =
		request.headers.get("x-hub-signature-256") ??
		request.headers.get("x-meta-signature");
	const url = new URL(request.url);
	// BORD-298: Pre-resolve workspace for signature validation.
	// If ?w= is absent, attempt to extract phone_number_id from the payload and
	// look up the owning workspace so we can fetch the correct signing secret.
	// This prevents legitimate inbound messages from being rejected as invalid_signature
	// when the webhook URL was registered without the ?w= query parameter.
	// BORD-1131: `?w=` is untrusted (any signed-up workspace admin sets its own
	// signing secret). A workspace that owns the payload's phone/WABA always
	// replaces it, and a FAILED lookup never falls back to it: it answers a
	// retriable 503 so Meta redelivers. The hint chooses the secret only when
	// no workspace owns the payload's phone/WABA (or it carries neither).
	let resolvedWorkspaceId =
		workspaceId ?? url.searchParams.get("w") ?? undefined;
	markStage("resolve_workspace", resolvedWorkspaceId);
	let quickParse: unknown;
	try {
		quickParse = JSON.parse(rawBody) as unknown;
	} catch {
		// Non-JSON body — signature will fail below; that's correct behaviour.
	}
	const earlyPhoneNumberId = extractUnambiguousPhoneNumberId(quickParse);
	// Account-level WABAs route only deliveries without a phone id: a messages
	// batch keeps routing by its phone (channels.waba_id may be unset).
	const resolvedWabaId =
		extractTemplateLifecycleWabaId(quickParse) ??
		(earlyPhoneNumberId ? undefined : extractAccountLevelWabaId(quickParse));
	const routingLookup = earlyPhoneNumberId
		? await lookupWorkspaceByPhoneNumberId(earlyPhoneNumberId)
		: resolvedWabaId
			? await lookupWorkspaceByWabaId(resolvedWabaId)
			: undefined;
	if (routingLookup?.kind === "error") {
		logWebhookIngestionFailure({
			source,
			traceId,
			requestId,
			bodyHash,
			bodyLength: rawBody.length,
			deliveryId,
			resolvedWorkspaceId: undefined,
			stage: "resolve_workspace",
			error: new Error(
				`workspace lookup by ${earlyPhoneNumberId ? "phone_number_id" : "waba_id"} failed`,
			),
		});
		return buildRetryResponse({
			requestId,
			traceId,
			stage: "resolve_workspace",
		});
	}
	if (routingLookup?.kind === "found") {
		resolvedWorkspaceId = routingLookup.workspaceId;
	}
	markStage("resolve_signature_secret", resolvedWorkspaceId);
	let signatureSecret: string | undefined;
	if (resolvedWorkspaceId) {
		try {
			signatureSecret = await resolveWorkspaceSecret(
				"webhook-signing-secret",
				resolvedWorkspaceId,
				// A routed id came from a phone_number_routing/channels row and
				// names a workspace; the `?w=` hint may not, so only a routed id
				// lets the secret read start before the workspace check returns.
				{ workspaceIdFromRow: routingLookup?.kind === "found" },
			);
		} catch {
			// Secret lookup failed — treat as unsigned (signature will not validate).
			signatureSecret = undefined;
		}
	} else if (isSelfHosted()) {
		signatureSecret = process.env.WEBHOOK_SIGNATURE_SECRET;
	}
	const signatureValid = isMetaSignatureValid(
		rawBody,
		signatureHeader,
		signatureSecret,
	);
	if (!signatureValid && unverifiedSignatureGuard) {
		// BORD-1093: a signature that does not verify gets no Arcjet exemption.
		markStage("arcjet_unverified_signature", resolvedWorkspaceId);
		const denied = await unverifiedSignatureGuard();
		if (denied) {
			return denied;
		}
	}
	// SELF_HOSTED=true that the fail-safe refused (deployment-mode.ts): the env
	// signing secret no longer stands in, so genuine deliveries fail the HMAC.
	// Answer 503 (Meta retries for days) and log every time, rather than a 200
	// "invalid_signature" that silently drops them while the operator fixes it.
	if (
		!signatureValid &&
		(await resolveDeploymentMode(undefined, resolvedWorkspaceId)) ===
			"self_hosted_refused"
	) {
		logWebhookIngestionFailure({
			source,
			traceId,
			requestId,
			bodyHash,
			bodyLength: rawBody.length,
			deliveryId,
			resolvedWorkspaceId,
			stage: "self_hosted_refused",
			error: new Error(
				"SELF_HOSTED=true is refused (several workspaces have members, or not SELF_HOSTED_WORKSPACE_ID): delivery not verifiable",
			),
		});
		return buildRetryResponse({
			requestId,
			traceId,
			stage: "self_hosted_refused",
		});
	}
	const normalizedHeaders = normalizeHeaders(request.headers);

	let parsedBody: unknown = null;
	try {
		parsedBody = JSON.parse(rawBody) as unknown;
	} catch {
		markStage("record_invalid_json", resolvedWorkspaceId);
		const event = await recordWebhookEvent({
			source,
			topic: "invalid_json",
			deliveryId,
			dedupeKey: `${source}:${deliveryId ?? bodyHash}`,
			signatureHeader: signatureHeader ?? undefined,
			signatureValid,
			requestHeaders: normalizedHeaders,
			rawBody,
			payload: {
				parseError: true,
				bodyHash,
			},
			traceId, // BORD-207
		});

		console.log(
			JSON.stringify({
				trace_id: traceId,
				event: "webhook.ingress",
				topic: "invalid_json",
				signatureValid,
			}),
		); // BORD-207

		return NextResponse.json(
			{
				accepted: false,
				reason: "invalid_json",
				requestId,
				webhookEventId: event.id,
				signatureValid,
			},
			// Meta requires HTTP 200 for all webhook POST requests - non-200 triggers
			// exponential retries. The event is recorded so operators can inspect it.
			{ status: 200 },
		);
	}

	const payload = webhookEnvelopeSchema.safeParse(parsedBody);
	if (!payload.success) {
		markStage("record_invalid_payload", resolvedWorkspaceId);
		const event = await recordWebhookEvent({
			source,
			topic: "invalid_payload",
			deliveryId,
			dedupeKey: `${source}:${deliveryId ?? bodyHash}`,
			signatureHeader: signatureHeader ?? undefined,
			signatureValid,
			requestHeaders: normalizedHeaders,
			rawBody,
			payload: {
				validationIssues: payload.error.flatten(),
				bodyHash,
			},
			traceId, // BORD-207
		});

		console.log(
			JSON.stringify({
				trace_id: traceId,
				event: "webhook.ingress",
				topic: "invalid_payload",
				signatureValid,
			}),
		); // BORD-207

		return NextResponse.json(
			{
				accepted: false,
				reason: "invalid_payload",
				requestId,
				webhookEventId: event.id,
				signatureValid,
			},
			// Meta requires HTTP 200 for all webhook POST requests.
			{ status: 200 },
		);
	}

	const summary = summarizeWebhookEnvelope(payload.data);
	// BORD-157: Extract phone_number_id for workspace routing
	const phoneNumberId = extractUnambiguousPhoneNumberId(payload.data);
	const wabaId =
		resolvedWabaId ??
		extractTemplateLifecycleWabaId(payload.data) ??
		(phoneNumberId ? undefined : extractAccountLevelWabaId(payload.data));
	// BORD-1131: storage routes by the payload's phone/WABA. Pin it to the
	// workspace whose secret verified this delivery so it can never store it
	// under another one (it throws → 503 instead). Not pinned when unverified,
	// when no workspace secret was used (self-hosted WEBHOOK_SIGNATURE_SECRET),
	// or when the payload has no phone/WABA to route by (unchanged).
	const verifiedWorkspaceId =
		signatureValid && (phoneNumberId || wabaId)
			? resolvedWorkspaceId
			: undefined;
	// A verified delivery must not name another workspace's WABA in an
	// account_update the worker applies by WABA alone (see
	// extractAccountUpdateWabaIds). Routing validates at most one id, and a
	// batch pinned by its phone is not checked by WABA at all. One query, capped.
	if (signatureValid && resolvedWorkspaceId) {
		const accountUpdateWabaIds = extractAccountUpdateWabaIds(parsedBody);
		const owners =
			accountUpdateWabaIds.length === 0
				? undefined
				: accountUpdateWabaIds.length > MAX_ACCOUNT_UPDATE_WABAS
					? ({ kind: "error" } as const)
					: await listActiveWorkspacesOwningWabas(accountUpdateWabaIds);
		if (
			owners &&
			(owners.kind === "error" ||
				owners.workspaceIds.some((id) => id !== resolvedWorkspaceId))
		) {
			logWebhookIngestionFailure({
				source,
				traceId,
				requestId,
				bodyHash,
				bodyLength: rawBody.length,
				deliveryId,
				resolvedWorkspaceId,
				stage: "verify_waba_owner",
				error: new Error(
					owners.kind === "error"
						? "waba owner lookup failed or too many WABAs"
						: "account_update names a WABA owned by another workspace",
				),
			});
			return buildRetryResponse({
				requestId,
				traceId,
				stage: "verify_waba_owner",
			});
		}
		// D-7: every phone number id and entry WABA id must belong to the
		// verified workspace (see verifyDeliveryRouting), else nothing is stored.
		markStage("verify_routing", resolvedWorkspaceId);
		const routing = await verifyDeliveryRouting({
			payload: parsedBody,
			workspaceId: resolvedWorkspaceId,
			routedPhoneNumberId:
				routingLookup?.kind === "found" && earlyPhoneNumberId
					? earlyPhoneNumberId
					: undefined,
			routedWabaId:
				routingLookup?.kind === "found" && !earlyPhoneNumberId
					? resolvedWabaId
					: undefined,
			allowUnresolved: await isSingleTenantSelfHosted(
				undefined,
				resolvedWorkspaceId,
			),
		});
		if (!routing.ok) {
			logWebhookIngestionFailure({
				source,
				traceId,
				requestId,
				bodyHash,
				bodyLength: rawBody.length,
				deliveryId,
				resolvedWorkspaceId,
				stage: "verify_routing",
				error: new Error(`delivery routing refused: ${routing.reason}`),
			});
			return buildRetryResponse({
				requestId,
				traceId,
				stage: "verify_routing",
			});
		}
	}
	markStage("record_webhook_event", resolvedWorkspaceId);
	const webhookEvent = await recordWebhookEvent({
		source,
		topic: summary.topic,
		deliveryId,
		dedupeKey: `${source}:${deliveryId ?? bodyHash}`,
		signatureHeader: signatureHeader ?? undefined,
		signatureValid,
		requestHeaders: normalizedHeaders,
		rawBody,
		payload: toJson(payload.data),
		workspaceId: verifiedWorkspaceId,
		phoneNumberId,
		wabaId,
		traceId, // BORD-207
	});

	console.log(
		JSON.stringify({
			trace_id: traceId,
			event: "webhook.ingress",
			topic: summary.topic,
			signatureValid,
			messageCount: summary.messageCount,
		}),
	); // BORD-207

	if (!signatureValid) {
		return NextResponse.json(
			{
				accepted: false,
				reason: "invalid_signature",
				requestId,
				webhookEventId: webhookEvent.id,
				signatureValid,
				summary,
			},
			// Meta requires HTTP 200 for all webhook POST requests.
			// The event is recorded so operators can audit invalid-signature deliveries.
			{ status: 200 },
		);
	}

	markStage(
		"queue_outbox_job",
		webhookEvent.workspace_id ?? resolvedWorkspaceId,
	);
	const webhookOutboxDedupeKey = `webhook:${webhookEvent.id}`;
	let outboxJobId: string | undefined;
	try {
		const outboxJob = await queueOutboxJob({
			jobType: "process_webhook_event",
			dedupeKey: webhookOutboxDedupeKey,
			priority: OUTBOX_PRIORITY.WEBHOOK_INGEST,
			// Use the workspace_id that was resolved and stored on the webhook_event row.
			// This handles the case where ?w= was absent and workspace was resolved via
			// the channels/single-workspace fallback inside recordWebhookEventRowInSupabase.
			workspaceId: webhookEvent.workspace_id,
			traceId, // BORD-207: propagate trace_id to outbox
			payload: toJson({
				webhookEventId: webhookEvent.id,
				topic: summary.topic,
				messageCount: summary.messageCount,
				statusCount: summary.statusCount,
			}),
		});
		outboxJobId = outboxJob.id;
	} catch (error) {
		if (!isDuplicateWebhookOutboxJobError(error)) {
			throw error;
		}
		// Meta retries may re-enter after recordWebhookEvent returned an existing row
		// whose process_webhook_event job is already queued or completed. Treat the
		// unique dedupe-key conflict as idempotent success so Meta stops retrying
		// and we do not turn a healthy duplicate into a production 503.
		console.log(
			JSON.stringify({
				trace_id: traceId,
				event: "webhook.outbox_duplicate",
				webhookEventId: webhookEvent.id,
				dedupeKey: webhookOutboxDedupeKey,
			}),
		);
	}

	return NextResponse.json({
		accepted: true,
		requestId,
		traceId, // BORD-207: return trace_id to caller
		signatureValid,
		webhookEventId: webhookEvent.id,
		outboxJobId,
		summary,
	});
};
