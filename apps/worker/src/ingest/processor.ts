/**
 * BORD-1110 (ADR Q §3.5): one SQS ingest message → today's api ingest
 * (apps/api/lib/meta-webhook.ts `ingestMetaWebhookInner`, :488-776), replayed
 * from the raw body the ingress Lambda stored in S3, through the same public
 * `@repo/database` calls with the same inputs.
 *
 * Steps and outcomes (delete = remove from the queue; keep = redelivered after
 * the 120 s visibility timeout, DLQ after 5 receives):
 *  1. parseIngestMessage. Invalid → `invalid_message` (delete); a well-formed
 *     message whose key does not end in its sha256 → `hash_mismatch` (keep).
 *  2. store.get(s3Key). null (NoSuchKey) or AccessDenied (no s3:ListBucket, so
 *     a missing key is 403) → `missing_object`; SDK checksum error →
 *     `hash_mismatch`; any other error → `transient_error`. All keep.
 *  3. sha256Hex(bytes) === msg.sha256, else `hash_mismatch` (keep).
 *  4. S3 metadata (RAW_METADATA_KEYS, untrusted strings): `source` must be a
 *     WebhookSource (else `invalid_metadata`, keep); the signature counts only
 *     when well-formed; `w` only when it is a UUID.
 *  5. Verdicts that need no lookup (D-6: the only mismatches that delete):
 *     no well-formed signature → `missing_signature`; bytes that are not
 *     canonical UTF-8 (they must re-encode to themselves) →
 *     `non_canonical_body`. Then bytes = UTF-8 of the api's rawBody (decoded
 *     like `request.text()`: TextDecoder, BOM stripped, invalid → U+FFFD), so
 *     the HMAC on the bytes is the api's isMetaSignatureValid(rawBody) and
 *     sha256(bytes) is the api's bodyHash.
 *  6. Workspace, as the api resolves it (`w` hint, overridden by the
 *     unambiguous phone number id, else by the template lifecycle WABA id,
 *     else — only without a phone id — by the account-level WABA id, #1667:
 *     account_update's value.waba_info.waba_id, entry.id for the others),
 *     with BORD-1131's lookupWorkspaceBy* (found / not_found / error, one
 *     memoised result per id and message), failing closed (ADR D-6): a lookup
 *     `error` is `transient_error` (keep) in every mode, as the api answers 503;
 *     `not_found` is `transient_error` in hosted mode, never a fallback to `?w=`
 *     or to "no workspace", while self-hosted (single tenant) keeps the api's
 *     fallback (the hint's secret, else the platform secret).
 *  7. Tenant-bound re-check: resolveWorkspaceSecret("webhook-signing-secret",
 *     workspace); any throw (the TypeError of a failed workspace read,
 *     vault_rpc_error, vault_secret_missing) is `transient_error` (keep). With
 *     no workspace: the platform WEBHOOK_SIGNATURE_SECRET only when
 *     SELF_HOSTED=true. HMAC via verifyMetaSignature (constant time). Not valid
 *     → `signature_mismatch`: NO OLTP row (BORD-1110 AC, MSG-03), warn log
 *     `ingest.signature_mismatch` on every receive (metric filter), and the
 *     message is KEPT (→ DLQ after 5 receives, S3 keeps the body) whenever a
 *     lookup took part (D-6, review B1); deleted only when no lookup did.
 *  8. Valid: the api's rows with the api's inputs. invalid_json /
 *     invalid_payload (no job) → delete once stored. They stay unpinned, as in
 *     the api: they carry no routing input, so on real Postgres the adapter
 *     never stores them (hosted: unroutable; self-hosted: channel_id '') and
 *     they are `transient_error`, kept → DLQ, like the api's 503 for ever.
 *     Pinning them would need packages/database to store `channel_id` null.
 *  9. Tenant routing (ADR D-7): EVERY id the envelope carries — each
 *     entry[].id (WABA; this includes the template lifecycle WABA the adapter
 *     routes by), each account-level value.waba_info.waba_id (an entry whose
 *     every change is an account_update naming one is checked by those, not
 *     by its entry.id: a business portfolio id on MM_LITE_TERMS_SIGNED) and each
 *     changes[].value.metadata.phone_number_id (this
 *     includes the phone id the adapter routes by) — must resolve to the
 *     verified workspace: another workspace → `routing_conflict` (kept, logged
 *     as `ingest.signature_mismatch`); a lookup `error` or `not_found` →
 *     transient (kept), in every mode; a non-string id → `routing_conflict`;
 *     more than MAX_ROUTING_IDS distinct ids → `routing_conflict` before any
 *     per-id lookup. Skipped only with no verified workspace (self-hosted
 *     platform secret: single tenant).
 * 10. The topic row with the api's input (phoneNumberId, wabaId) and, as the
 *     api does since BORD-1131 (meta-webhook.ts:673-697), storage pinned to the
 *     verified workspace whenever the row carries a phone or WABA id: the
 *     adapter then routes only inside that workspace and throws (transient,
 *     kept) when the phone or WABA belongs elsewhere at write time, so an
 *     ownership change between step 9 and the write stores nothing. The row's
 *     workspace must still equal the verified one (the dedupe key is global:
 *     a redelivery can return another tenant's existing row), else no job +
 *     `routing_conflict` (kept). Then the process_webhook_event job (same
 *     dedupe key, priority, workspace, payload); the duplicate outbox conflict
 *     is success (`duplicate`). DB errors → `transient_error` (keep).
 *
 * Dedupe key: `${source}:${msg.sha256}` — the api's `${source}:${deliveryId ??
 * bodyHash}` with deliveryId absent (Meta sends none, F3); see step 6 for
 * bodyHash = msg.sha256. The divergences from the api are listed in the PR.
 */
import { randomUUID } from "node:crypto";
import {
	lookupWorkspaceByPhoneNumberId,
	lookupWorkspaceByWabaId,
	OUTBOX_PRIORITY,
	queueOutboxJob,
	recordWebhookEvent,
	resolveWorkspaceSecret,
	type WebhookWorkspaceLookup,
} from "@repo/database";
import { keys } from "@repo/database/keys";
import type { Json } from "@repo/database/types";
import {
	parseIngestMessage,
	QUEUE_LOG_EVENTS,
	type QueueLogEvent,
	RAW_METADATA_KEYS,
	WEBHOOK_SOURCES,
	type WebhookSource,
} from "@repo/queue";
import {
	accountLevelInfoWabaId,
	extractAccountLevelWabaId,
	extractTemplateLifecycleWabaId,
	extractUnambiguousPhoneNumberId,
	isWellFormedMetaSignature,
	sha256Hex,
	verifyMetaSignature,
} from "@repo/queue/meta";
import type {
	RawWebhookMetadata,
	RawWebhookObject,
	RawWebhookStore,
} from "@repo/queue/raw-store";
import type { SqsReceivedMessage } from "@repo/queue/sqs";
import {
	summarizeWebhookEnvelope,
	webhookEnvelopeSchema,
} from "@repo/whatsapp";
import {
	emitIngestLog,
	errorName,
	type IngestLogLevel,
	type IngestLogSink,
	safeErrorMessage,
} from "./log";

export const INGEST_OUTCOMES = [
	"recorded",
	"duplicate",
	"invalid_json",
	"invalid_payload",
	"signature_mismatch",
	"routing_conflict",
	"invalid_message",
	"missing_object",
	"hash_mismatch",
	"invalid_metadata",
	"transient_error",
] as const;
export type IngestOutcome = (typeof INGEST_OUTCOMES)[number];

/**
 * Deleted outcomes; every other one is kept for redelivery (→ DLQ after 5).
 * `signature_mismatch` decides per verdict: deleted only when no lookup took
 * part (missing signature, non-canonical body, nothing to resolve), kept
 * otherwise (ADR D-6).
 */
export const DELETING_OUTCOMES: ReadonlySet<IngestOutcome> = new Set([
	"recorded",
	"duplicate",
	"invalid_json",
	"invalid_payload",
	"invalid_message",
]);

const OUTCOME_LOG: Record<
	IngestOutcome,
	{ readonly event: QueueLogEvent; readonly level: IngestLogLevel }
> = {
	recorded: { event: QUEUE_LOG_EVENTS.ingestRecorded, level: "info" },
	invalid_json: { event: QUEUE_LOG_EVENTS.ingestRecorded, level: "info" },
	invalid_payload: { event: QUEUE_LOG_EVENTS.ingestRecorded, level: "info" },
	duplicate: { event: QUEUE_LOG_EVENTS.ingestDuplicate, level: "info" },
	signature_mismatch: {
		event: QUEUE_LOG_EVENTS.ingestSignatureMismatch,
		level: "warn",
	},
	// A tenant-bound check failed: same alarm as a signature mismatch.
	routing_conflict: {
		event: QUEUE_LOG_EVENTS.ingestSignatureMismatch,
		level: "warn",
	},
	invalid_message: { event: QUEUE_LOG_EVENTS.ingestFailed, level: "warn" },
	missing_object: { event: QUEUE_LOG_EVENTS.ingestFailed, level: "warn" },
	transient_error: { event: QUEUE_LOG_EVENTS.ingestFailed, level: "warn" },
	hash_mismatch: { event: QUEUE_LOG_EVENTS.ingestFailed, level: "error" },
	invalid_metadata: { event: QUEUE_LOG_EVENTS.ingestFailed, level: "error" },
};

/**
 * At most this many distinct ids (entry WABA ids + change phone number ids)
 * are looked up per delivery (ADR D-7); a delivery naming more is kept as
 * `routing_conflict` / `too_many_routing_ids` (→ DLQ).
 */
export const MAX_ROUTING_IDS = 32;

export type IngestResult = {
	readonly outcome: IngestOutcome;
	readonly delete: boolean;
};

export type IngestProcessorDeps = {
	readonly store: Pick<RawWebhookStore, "get">;
	readonly log?: IngestLogSink;
	readonly now?: () => number;
	/** A new trace id per processed message, as the api makes one per request. */
	readonly newTraceId?: () => string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EDGE_KEY_ID =
	/^(platform|ws:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;
const RAW_WEBHOOK_KEY =
	/^webhook-raw\/\d{4}\/\d{2}\/\d{2}\/([0-9a-f]{64})\.json$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const SAFE_TOPIC = /^[a-z][a-z0-9_]{0,63}$/;

/** Like `request.text()`: UTF-8, BOM stripped, invalid sequences → U+FFFD. */
const utf8 = new TextDecoder();

const isSelfHosted = () => keys().SELF_HOSTED === "true";

const toJson = (value: unknown): Json =>
	JSON.parse(JSON.stringify(value)) as Json;

const errorHaystack = (error: unknown) =>
	error instanceof Error
		? `${error.name}\n${error.message}\n${error.stack ?? ""}`.toLowerCase()
		: String(error).toLowerCase();

/** apps/api/lib/meta-webhook.ts:367-370. */
const isDuplicateWebhookOutboxJobError = (error: unknown): boolean =>
	errorHaystack(error).includes("outbox_jobs_workspace_id_dedupe_key_key");

/** A well-formed message whose s3Key names another body (schema refine failed). */
const claimedHashOfMismatchedKey = (body: string): string | null => {
	try {
		const value = JSON.parse(body) as { s3Key?: unknown; sha256?: unknown };
		if (typeof value.s3Key !== "string" || typeof value.sha256 !== "string") {
			return null;
		}
		const key = RAW_WEBHOOK_KEY.exec(value.s3Key);
		return key && SHA256_HEX.test(value.sha256) && key[1] !== value.sha256
			? value.sha256
			: null;
	} catch {
		return null;
	}
};

const storeFailureOutcome = (error: unknown): IngestOutcome => {
	const status = (error as { $metadata?: { httpStatusCode?: unknown } })
		?.$metadata?.httpStatusCode;
	const name = errorName(error);
	if (
		name === "AccessDenied" ||
		name === "NoSuchKey" ||
		status === 403 ||
		status === 404
	) {
		return "missing_object";
	}
	if (/checksum mismatch/i.test(errorHaystack(error))) return "hash_mismatch";
	return "transient_error";
};

type RawMetadata = {
	readonly source: WebhookSource | null;
	readonly signature: string | null;
	readonly workspaceHint: string | undefined;
	readonly edgeKey: string | undefined;
};

const readRawMetadata = (metadata: RawWebhookMetadata): RawMetadata => {
	const read = (key: string): string | undefined => {
		const value = Object.hasOwn(metadata, key) ? metadata[key] : undefined;
		return typeof value === "string" ? value : undefined;
	};
	const source = read(RAW_METADATA_KEYS.source);
	const signature = read(RAW_METADATA_KEYS.signature);
	const hint = read(RAW_METADATA_KEYS.workspaceHint);
	const edgeKey = read(RAW_METADATA_KEYS.edgeKey);
	return {
		source:
			source !== undefined &&
			(WEBHOOK_SOURCES as readonly string[]).includes(source)
				? (source as WebhookSource)
				: null,
		signature: isWellFormedMetaSignature(signature) ? signature : null,
		workspaceHint:
			hint !== undefined && UUID.test(hint) ? hint.toLowerCase() : undefined,
		edgeKey:
			edgeKey !== undefined && EDGE_KEY_ID.test(edgeKey) ? edgeKey : undefined,
	};
};

type RoutingIds = {
	readonly phoneNumberIds: readonly string[];
	readonly wabaIds: readonly string[];
	/** A phone number id or entry id that is present but not a non-empty string. */
	readonly malformed: boolean;
};

/**
 * Every id a Meta envelope routes by (ADR D-7), deduplicated: each
 * changes[].value.metadata.phone_number_id, each entry[].id (the WABA), and
 * the value.waba_info.waba_id of an account-level change (#1667, the api's
 * pick for any account-level field). entry.id is skipped only for an entry
 * whose every change is an account_update naming its WABA in waba_info: on
 * MM_LITE_TERMS_SIGNED, entry.id is a business portfolio id, which no channel
 * carries (it would never resolve). Meta documents entry.id as the WABA for
 * the other account-level fields, so it is still checked for them.
 */
const collectRoutingIds = (envelope: {
	readonly entry: readonly {
		readonly id: unknown;
		readonly changes: readonly Record<string, unknown>[];
	}[];
}): RoutingIds => {
	const phoneNumberIds = new Set<string>();
	const wabaIds = new Set<string>();
	let malformed = false;
	for (const entry of envelope.entry) {
		let routesByEntryId = entry.changes.length === 0;
		for (const change of entry.changes) {
			const infoWabaId = accountLevelInfoWabaId(change);
			if (infoWabaId !== undefined) wabaIds.add(infoWabaId);
			if (
				infoWabaId === undefined ||
				String((change as { readonly field?: unknown }).field ?? "") !==
					"account_update"
			) {
				routesByEntryId = true;
			}
		}
		if (routesByEntryId) {
			if (typeof entry.id === "string" && entry.id !== "") {
				wabaIds.add(entry.id);
			} else {
				malformed = true;
			}
		}
		for (const change of entry.changes) {
			const value = change.value;
			const metadata =
				value && typeof value === "object"
					? (value as { readonly metadata?: unknown }).metadata
					: undefined;
			if (!metadata || typeof metadata !== "object") continue;
			const phone = (metadata as { readonly phone_number_id?: unknown })
				.phone_number_id;
			if (phone === undefined || phone === null) continue;
			if (typeof phone === "string" && phone !== "") {
				phoneNumberIds.add(phone);
			} else {
				malformed = true;
			}
		}
	}
	return {
		phoneNumberIds: [...phoneNumberIds],
		wabaIds: [...wabaIds],
		malformed,
	};
};

export const createIngestProcessor = (deps: IngestProcessorDeps) => {
	const log = deps.log ?? emitIngestLog;
	const now = deps.now ?? Date.now;
	const newTraceId = deps.newTraceId ?? randomUUID;

	return async (message: SqsReceivedMessage): Promise<IngestResult> => {
		const started = now();
		// Safe fields only (see log.ts); added as they become known.
		const fields: Record<string, unknown> = {};
		let stage = "parse_message";
		// One lookup per id and message (the memoised result object). BORD-1131
		// keeps `error` apart from `not_found`; a throw counts as `error`.
		const routedBy = new Map<string, Promise<WebhookWorkspaceLookup>>();
		const lookupWorkspace = (kind: "phone" | "waba", id: string) => {
			const key = `${kind}:${id}`;
			let pending = routedBy.get(key);
			if (!pending) {
				pending = (async () =>
					kind === "phone"
						? lookupWorkspaceByPhoneNumberId(id)
						: lookupWorkspaceByWabaId(id))().catch(
					(): WebhookWorkspaceLookup => ({ kind: "error" }),
				);
				routedBy.set(key, pending);
			}
			return pending;
		};

		const finish = (
			outcome: IngestOutcome,
			extra: Record<string, unknown> = {},
			deleteMessage: boolean = DELETING_OUTCOMES.has(outcome),
		): IngestResult => {
			const shouldDelete = deleteMessage;
			const { event, level } = OUTCOME_LOG[outcome];
			log(level, {
				event,
				outcome,
				action: shouldDelete ? "delete" : "keep",
				...fields,
				...extra,
				receiveCount: message.receiveCount,
				latencyMs: Math.max(0, now() - started),
			});
			return { outcome, delete: shouldDelete };
		};

		try {
			const parsed = parseIngestMessage(message.body);
			if (!parsed) {
				const claimed = claimedHashOfMismatchedKey(message.body);
				if (claimed) {
					fields.sha256Prefix = claimed.slice(0, 12);
					return finish("hash_mismatch", { stage });
				}
				return finish("invalid_message", { stage });
			}
			fields.sha256Prefix = parsed.sha256.slice(0, 12);

			stage = "verify_key";
			if (!parsed.s3Key.endsWith(`/${parsed.sha256}.json`)) {
				return finish("hash_mismatch", { stage });
			}

			stage = "get_object";
			let object: RawWebhookObject | null;
			try {
				object = await deps.store.get(parsed.s3Key);
			} catch (error) {
				return finish(storeFailureOutcome(error), {
					stage,
					error: errorName(error),
				});
			}
			if (!object) return finish("missing_object", { stage });

			stage = "verify_hash";
			const bytes = object.body;
			if (sha256Hex(bytes) !== parsed.sha256) {
				return finish("hash_mismatch", { stage });
			}
			fields.bytes = bytes.length;

			stage = "read_metadata";
			const metadata = readRawMetadata(object.metadata);
			if (metadata.edgeKey) fields.edgeKey = metadata.edgeKey;
			if (!metadata.source) return finish("invalid_metadata", { stage });
			const source = metadata.source;
			fields.source = source;
			const traceId = newTraceId();
			fields.traceId = traceId;
			const rawBody = utf8.decode(bytes);
			const bodyHash = parsed.sha256;
			const dedupeKey = `${source}:${bodyHash}`;

			// Step 5: verdicts that need no lookup.
			stage = "verify_signature";
			const signature = metadata.signature;
			if (signature === null) {
				return finish(
					"signature_mismatch",
					{ stage, reason: "missing_signature" },
					true,
				);
			}
			if (!Buffer.from(rawBody, "utf8").equals(bytes)) {
				return finish(
					"signature_mismatch",
					{ stage, reason: "non_canonical_body" },
					true,
				);
			}

			// Step 6: meta-webhook.ts:515-553 (BORD-1131), failing closed in
			// hosted mode (D-6).
			stage = "resolve_workspace";
			let resolvedWorkspaceId = metadata.workspaceHint;
			let resolvedWabaId: string | undefined;
			let lookupConsulted = false;
			let quickParse: unknown;
			let isJson = true;
			try {
				quickParse = JSON.parse(rawBody) as unknown;
			} catch {
				// Non-JSON body: the workspace stays the hint (api behaviour).
				isJson = false;
			}
			if (isJson) {
				const earlyPhoneNumberId = extractUnambiguousPhoneNumberId(quickParse);
				// meta-webhook.ts (#1667): account-level WABAs route only
				// deliveries without a phone id (a messages batch keeps routing
				// by its phone); account_update reads value.waba_info.waba_id.
				resolvedWabaId =
					extractTemplateLifecycleWabaId(quickParse) ??
					(earlyPhoneNumberId
						? undefined
						: extractAccountLevelWabaId(quickParse));
				const routed = earlyPhoneNumberId
					? await lookupWorkspace("phone", earlyPhoneNumberId)
					: resolvedWabaId
						? await lookupWorkspace("waba", resolvedWabaId)
						: undefined;
				if (routed) {
					lookupConsulted = true;
					if (routed.kind === "found") {
						resolvedWorkspaceId = routed.workspaceId;
					} else if (routed.kind === "error" || !isSelfHosted()) {
						// `error`: the api answers 503 in every mode. `not_found`:
						// hosted fails closed; self-hosted keeps the api's fallback
						// (the hint's secret, else the platform secret).
						return finish("transient_error", {
							stage,
							reason: "unresolved_routing_id",
							lookup: routed.kind,
						});
					}
				}
			}

			// Step 7: meta-webhook.ts:554-573; every throw is transient (D-6).
			stage = "resolve_signature_secret";
			let signatureSecret: string | undefined;
			if (resolvedWorkspaceId) {
				lookupConsulted = true;
				try {
					signatureSecret = await resolveWorkspaceSecret(
						"webhook-signing-secret",
						resolvedWorkspaceId,
					);
				} catch (error) {
					return finish("transient_error", {
						stage,
						error: errorName(error),
					});
				}
			} else if (isSelfHosted()) {
				signatureSecret = process.env.WEBHOOK_SIGNATURE_SECRET;
			}

			stage = "verify_signature";
			const signatureValid =
				signatureSecret !== undefined &&
				verifyMetaSignature(bytes, signature, signatureSecret);
			// Kept whenever a lookup took part: routing can change, the secret
			// read cannot tell a missing workspace from a failed one, and a
			// redrive re-checks it (D-6).
			const mismatch = (reason: string, extra: Record<string, unknown> = {}) =>
				finish(
					"signature_mismatch",
					{
						stage,
						reason,
						...(resolvedWorkspaceId
							? { workspaceId: resolvedWorkspaceId }
							: {}),
						...extra,
					},
					!lookupConsulted,
				);
			const conflict = (reason: string, extra: Record<string, unknown> = {}) =>
				finish("routing_conflict", {
					stage,
					reason,
					...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
					...extra,
				});
			if (!signatureValid) {
				return mismatch(signatureSecret ? "signature_invalid" : "no_secret");
			}

			// The edge only stores headers, not the request: record the one we have,
			// under Meta's name (request_headers has no reader; see the PR body).
			const requestHeaders: Json = { "x-hub-signature-256": signature };
			const common = {
				source,
				dedupeKey,
				signatureHeader: signature,
				signatureValid,
				requestHeaders,
				rawBody,
				traceId,
			};
			let parsedBody: unknown = null;
			try {
				parsedBody = JSON.parse(rawBody) as unknown;
			} catch {
				// meta-webhook.ts:584-626. Unpinned, as in the api (step 8).
				stage = "record_invalid_json";
				const event = await recordWebhookEvent({
					...common,
					topic: "invalid_json",
					payload: { parseError: true, bodyHash },
				});
				return finish("invalid_json", {
					webhookEventId: event.id,
					workspaceId: event.workspace_id,
				});
			}

			const payload = webhookEnvelopeSchema.safeParse(parsedBody);
			if (!payload.success) {
				// meta-webhook.ts:628-667. Unpinned, as in the api (step 8).
				stage = "record_invalid_payload";
				const event = await recordWebhookEvent({
					...common,
					topic: "invalid_payload",
					payload: {
						validationIssues: payload.error.flatten(),
						bodyHash,
					} as unknown as Json,
				});
				return finish("invalid_payload", {
					webhookEventId: event.id,
					workspaceId: event.workspace_id,
				});
			}

			// meta-webhook.ts:761-767 (#1667).
			const summary = summarizeWebhookEnvelope(payload.data);
			const phoneNumberId = extractUnambiguousPhoneNumberId(payload.data);
			const wabaId =
				resolvedWabaId ??
				extractTemplateLifecycleWabaId(payload.data) ??
				(phoneNumberId ? undefined : extractAccountLevelWabaId(payload.data));
			const topic = SAFE_TOPIC.test(summary.topic) ? summary.topic : "other";

			// Step 9 (D-7): every entry WABA id and change phone number id must
			// resolve to the verified workspace.
			if (resolvedWorkspaceId) {
				stage = "verify_routing";
				const routing = collectRoutingIds(payload.data);
				if (routing.malformed) return conflict("malformed_routing_id");
				if (
					routing.phoneNumberIds.length + routing.wabaIds.length >
					MAX_ROUTING_IDS
				) {
					return conflict("too_many_routing_ids");
				}
				const owners = await Promise.all([
					...routing.phoneNumberIds.map((id) => lookupWorkspace("phone", id)),
					...routing.wabaIds.map((id) => lookupWorkspace("waba", id)),
				]);
				if (
					owners.some(
						(owner) =>
							owner.kind === "found" &&
							owner.workspaceId !== resolvedWorkspaceId,
					)
				) {
					return conflict("foreign_routing_id");
				}
				const unresolved = owners.filter((owner) => owner.kind !== "found");
				if (unresolved.length > 0) {
					return finish("transient_error", {
						stage,
						reason: "unresolved_routing_id",
						lookup: unresolved.some((owner) => owner.kind === "error")
							? "error"
							: "not_found",
					});
				}
			}

			// BORD-1131 / D-7: storage is pinned to the workspace whose secret
			// verified the delivery, with the api's rule (meta-webhook.ts:673-681):
			// whenever the row carries a phone or WABA id, the adapter routes only
			// inside that workspace and throws (transient, kept) when either one
			// belongs elsewhere at write time. Not pinned without a verified
			// workspace (self-hosted platform secret) or without a phone/WABA id.
			const verifiedWorkspaceId =
				phoneNumberId || wabaId ? resolvedWorkspaceId : undefined;
			stage = "record_webhook_event";
			const webhookEvent = await recordWebhookEvent({
				...common,
				topic: summary.topic,
				payload: toJson(payload.data),
				workspaceId: verifiedWorkspaceId,
				phoneNumberId,
				wabaId,
			});
			fields.webhookEventId = webhookEvent.id;
			// D-6: the dedupe key is global (a redelivery can return another
			// tenant's existing row), so queue nothing unless the row sits in the
			// workspace that verified it.
			if (
				resolvedWorkspaceId &&
				webhookEvent.workspace_id !== resolvedWorkspaceId
			) {
				stage = "verify_row_workspace";
				return conflict("row_workspace", {
					rowWorkspaceId: webhookEvent.workspace_id,
				});
			}
			fields.workspaceId = webhookEvent.workspace_id;

			// meta-webhook.ts:725-765.
			stage = "queue_outbox_job";
			try {
				const outboxJob = await queueOutboxJob({
					jobType: "process_webhook_event",
					dedupeKey: `webhook:${webhookEvent.id}`,
					priority: OUTBOX_PRIORITY.WEBHOOK_INGEST,
					workspaceId: webhookEvent.workspace_id,
					traceId,
					payload: toJson({
						webhookEventId: webhookEvent.id,
						topic: summary.topic,
						messageCount: summary.messageCount,
						statusCount: summary.statusCount,
					}),
				});
				return finish("recorded", { outboxJobId: outboxJob.id, topic });
			} catch (error) {
				if (!isDuplicateWebhookOutboxJobError(error)) throw error;
				return finish("duplicate", { topic });
			}
		} catch (error) {
			return finish("transient_error", {
				stage,
				error: errorName(error),
				errorDetail: safeErrorMessage(error),
			});
		}
	};
};
