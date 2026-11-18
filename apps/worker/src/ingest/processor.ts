/**
 * BORD-1110 (ADR Q §3.5): one SQS ingest message → today's api ingest
 * (apps/api/lib/meta-webhook.ts `ingestMetaWebhookInner`, :488-741), replayed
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
 *  5. The bytes are decoded like `request.text()` (TextDecoder: UTF-8, BOM
 *     stripped, invalid sequences → U+FFFD) and the workspace is resolved
 *     exactly like the api: `w` hint, overridden by the unambiguous phone
 *     number id (resolveWorkspaceByPhoneNumberId), else by the template
 *     lifecycle WABA id (resolveWorkspaceByWabaId).
 *  6. Tenant-bound re-check, computed as the api computes signatureValid: the
 *     secret is resolveWorkspaceSecret("webhook-signing-secret", workspace)
 *     with the api's catch → undefined; with no workspace, the platform
 *     WEBHOOK_SIGNATURE_SECRET only when SELF_HOSTED=true. The HMAC is checked
 *     on the bytes (verifyMetaSignature, constant time) and only when the bytes
 *     are canonical UTF-8 (they re-encode to themselves). Then bytes = UTF-8 of
 *     the api's rawBody, so this equals the api's isMetaSignatureValid(rawBody)
 *     and sha256(bytes) equals the api's bodyHash. Not valid →
 *     `signature_mismatch`: NO OLTP row (stricter than the api, which records a
 *     signature_valid=false row; BORD-1110 AC, MSG-03), warn log
 *     `ingest.signature_mismatch` (metric filter), delete.
 *  7. Valid: the api's rows. invalid_json / invalid_payload rows (same payload
 *     shapes, no job) → delete; otherwise the topic row (phoneNumberId, wabaId)
 *     and the process_webhook_event job (same dedupe key, priority, workspace
 *     from the row, payload); the duplicate outbox conflict is success
 *     (`duplicate`). DB errors → `transient_error` (keep).
 *
 * Dedupe key: `${source}:${msg.sha256}` — the api's `${source}:${deliveryId ??
 * bodyHash}` with deliveryId absent (Meta sends none, F3); see step 6 for
 * bodyHash = msg.sha256. The divergences from the api are listed in the PR.
 */
import { randomUUID } from "node:crypto";
import {
	OUTBOX_PRIORITY,
	queueOutboxJob,
	recordWebhookEvent,
	resolveWorkspaceByPhoneNumberId,
	resolveWorkspaceByWabaId,
	resolveWorkspaceSecret,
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
	"invalid_message",
	"missing_object",
	"hash_mismatch",
	"invalid_metadata",
	"transient_error",
] as const;
export type IngestOutcome = (typeof INGEST_OUTCOMES)[number];

/** Deleted outcomes; every other one is kept for redelivery (→ DLQ after 5). */
export const DELETING_OUTCOMES: ReadonlySet<IngestOutcome> = new Set([
	"recorded",
	"duplicate",
	"invalid_json",
	"invalid_payload",
	"signature_mismatch",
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
	invalid_message: { event: QUEUE_LOG_EVENTS.ingestFailed, level: "warn" },
	missing_object: { event: QUEUE_LOG_EVENTS.ingestFailed, level: "warn" },
	transient_error: { event: QUEUE_LOG_EVENTS.ingestFailed, level: "warn" },
	hash_mismatch: { event: QUEUE_LOG_EVENTS.ingestFailed, level: "error" },
	invalid_metadata: { event: QUEUE_LOG_EVENTS.ingestFailed, level: "error" },
};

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

/** apps/api/lib/meta-webhook.ts:345-365, verbatim patterns. */
const isLikelyTransientDatabaseError = (error: unknown): boolean => {
	const haystack = errorHaystack(error);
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
		workspaceHint: hint !== undefined && UUID.test(hint) ? hint : undefined,
		edgeKey:
			edgeKey !== undefined && EDGE_KEY_ID.test(edgeKey) ? edgeKey : undefined,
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

		const finish = (
			outcome: IngestOutcome,
			extra: Record<string, unknown> = {},
		): IngestResult => {
			const shouldDelete = DELETING_OUTCOMES.has(outcome);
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

			// meta-webhook.ts:510-528.
			stage = "resolve_workspace";
			let resolvedWorkspaceId = metadata.workspaceHint;
			let resolvedWabaId: string | undefined;
			try {
				const quickParse = JSON.parse(rawBody) as unknown;
				const earlyPhoneNumberId = extractUnambiguousPhoneNumberId(quickParse);
				resolvedWabaId = extractTemplateLifecycleWabaId(quickParse);
				if (earlyPhoneNumberId) {
					resolvedWorkspaceId =
						(await resolveWorkspaceByPhoneNumberId(earlyPhoneNumberId)) ??
						resolvedWorkspaceId;
				} else if (resolvedWabaId) {
					resolvedWorkspaceId =
						(await resolveWorkspaceByWabaId(resolvedWabaId)) ??
						resolvedWorkspaceId;
				}
			} catch {
				// Non-JSON body: the workspace stays the hint (api behaviour).
			}

			// meta-webhook.ts:529-548.
			stage = "resolve_signature_secret";
			let signatureSecret: string | undefined;
			let secretLookupFailed = false;
			if (resolvedWorkspaceId) {
				try {
					signatureSecret = await resolveWorkspaceSecret(
						"webhook-signing-secret",
						resolvedWorkspaceId,
					);
				} catch (error) {
					// A transient DB/Vault error is not a verdict: keep the message
					// (the api would record an unprocessed invalid row instead).
					if (isLikelyTransientDatabaseError(error)) {
						return finish("transient_error", {
							stage,
							error: errorName(error),
						});
					}
					signatureSecret = undefined;
					secretLookupFailed = true;
				}
			} else if (isSelfHosted()) {
				signatureSecret = process.env.WEBHOOK_SIGNATURE_SECRET;
			}

			stage = "verify_signature";
			const signature = metadata.signature;
			const canonicalUtf8 = Buffer.from(rawBody, "utf8").equals(bytes);
			const signatureValid =
				signature !== null &&
				canonicalUtf8 &&
				signatureSecret !== undefined &&
				verifyMetaSignature(bytes, signature, signatureSecret);
			const mismatch = (reason: string) =>
				finish("signature_mismatch", {
					stage,
					reason,
					...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
				});
			if (!signatureValid || signature === null) {
				return mismatch(
					signature === null
						? "missing_signature"
						: !signatureSecret
							? secretLookupFailed
								? "secret_lookup_failed"
								: "no_secret"
							: !canonicalUtf8
								? "non_canonical_body"
								: "signature_invalid",
				);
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
			// The api's invalid rows carry no routing input, so in hosted mode the
			// adapter cannot place them (it throws, the api answers 503 forever).
			// Here they are bound to the workspace whose secret verified them.
			const verifiedWorkspace = resolvedWorkspaceId
				? { workspaceId: resolvedWorkspaceId }
				: {};

			let parsedBody: unknown = null;
			try {
				parsedBody = JSON.parse(rawBody) as unknown;
			} catch {
				// meta-webhook.ts:559-601.
				stage = "record_invalid_json";
				const event = await recordWebhookEvent({
					...common,
					...verifiedWorkspace,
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
				// meta-webhook.ts:603-642.
				stage = "record_invalid_payload";
				const event = await recordWebhookEvent({
					...common,
					...verifiedWorkspace,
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

			// meta-webhook.ts:644-662.
			const summary = summarizeWebhookEnvelope(payload.data);
			const phoneNumberId = extractUnambiguousPhoneNumberId(payload.data);
			const wabaId =
				resolvedWabaId ?? extractTemplateLifecycleWabaId(payload.data);
			const topic = SAFE_TOPIC.test(summary.topic) ? summary.topic : "other";

			if (phoneNumberId && wabaId) {
				// The api verified with the phone number's workspace, but the adapter
				// routes the row by WABA first: require both to be the same tenant.
				stage = "verify_routing";
				if ((await resolveWorkspaceByWabaId(wabaId)) !== resolvedWorkspaceId) {
					return mismatch("routing_conflict");
				}
			}

			stage = "record_webhook_event";
			const webhookEvent = await recordWebhookEvent({
				...common,
				topic: summary.topic,
				payload: toJson(payload.data),
				phoneNumberId,
				wabaId,
			});
			fields.webhookEventId = webhookEvent.id;
			fields.workspaceId = webhookEvent.workspace_id;

			// meta-webhook.ts:690-730.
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
