import { z } from "zod";
import { DOORBELL_LANES, type DoorbellLane } from "./lanes";

/**
 * C3 message bodies (ADR Q §3.1, §4). Unknown keys are stripped, so a newer
 * producer can add fields without breaking an older consumer during a
 * rolling deploy. Parsers never throw: an invalid body is `null`.
 */

/** Upper bound for a queue message body; real ones are a few hundred bytes. */
export const MAX_QUEUE_MESSAGE_CHARS = 8192;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Job types look like `message.dispatch` or `process_webhook_event`. */
const JOB_KIND = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const RAW_WEBHOOK_KEY =
	/^webhook-raw\/\d{4}\/\d{2}\/\d{2}\/[0-9a-f]{64}\.json$/;

/** ISO 8601 with `Z` or an offset (PostgREST sends `…123456+00:00`). */
const timestamp = z.iso
	.datetime({ offset: true })
	.refine((value) => Number.isFinite(Date.parse(value)), "Invalid timestamp");

/** Doorbell: rung after an outbox enqueue commits; the row stays the truth. */
export type DoorbellMessage = {
	readonly jobId: string;
	/** outbox_jobs.job_type */
	readonly kind: string;
	readonly lane: DoorbellLane;
	readonly workspaceId: string;
	/** outbox_jobs.created_at */
	readonly enqueuedAt: string;
};

export const doorbellMessageSchema: z.ZodType<DoorbellMessage> = z.object({
	jobId: z.string().regex(UUID),
	kind: z.string().regex(JOB_KIND),
	lane: z.enum(DOORBELL_LANES),
	workspaceId: z.string().regex(UUID),
	enqueuedAt: timestamp,
});

/** Ingest pointer sent by the ingress Lambda after the raw body is in S3. */
export type IngestMessage = {
	/** `webhook-raw/yyyy/mm/dd/<sha256>.json` (buildRawWebhookKey). */
	readonly s3Key: string;
	/** Lowercase hex SHA-256 of the raw body bytes. */
	readonly sha256: string;
	readonly receivedAt: string;
	/** `null` when absent, ambiguous or the body is not JSON. */
	readonly phoneNumberId: string | null;
};

export const ingestMessageSchema: z.ZodType<IngestMessage> = z
	.object({
		s3Key: z.string().regex(RAW_WEBHOOK_KEY),
		sha256: z.string().regex(SHA256_HEX),
		receivedAt: timestamp,
		phoneNumberId: z.string().min(1).max(128).nullable(),
	})
	// The key is derived from the hash, never from input (ADR §9.11).
	.refine((message) => message.s3Key.endsWith(`/${message.sha256}.json`), {
		message: "s3Key must end with /<sha256>.json",
		path: ["s3Key"],
	});

const parseQueueMessage = <T>(schema: z.ZodType<T>, body: string): T | null => {
	if (
		typeof body !== "string" ||
		body.length === 0 ||
		body.length > MAX_QUEUE_MESSAGE_CHARS
	) {
		return null;
	}
	try {
		const result = schema.safeParse(JSON.parse(body));
		return result.success ? result.data : null;
	} catch {
		return null;
	}
};

/** SQS doorbell body → message, or `null` when invalid. Never throws. */
export const parseDoorbellMessage = (body: string): DoorbellMessage | null =>
	parseQueueMessage(doorbellMessageSchema, body);

/** SQS ingest body → message, or `null` when invalid. Never throws. */
export const parseIngestMessage = (body: string): IngestMessage | null =>
	parseQueueMessage(ingestMessageSchema, body);

/** Every raw webhook object lives under this prefix (IAM scopes to `webhook-raw/*`). */
export const RAW_WEBHOOK_PREFIX = "webhook-raw/";

/** `webhook-raw/yyyy/mm/dd/<sha256>.json`, date in UTC. Same body ⇒ same key. */
export const buildRawWebhookKey = (
	sha256: string,
	receivedAt: Date,
): string => {
	if (typeof sha256 !== "string" || !SHA256_HEX.test(sha256)) {
		throw new RangeError("sha256 must be 64 lowercase hex characters.");
	}
	const year =
		receivedAt instanceof Date ? receivedAt.getUTCFullYear() : Number.NaN;
	if (!(year >= 1000 && year <= 9999)) {
		throw new RangeError("receivedAt must be a valid Date.");
	}
	const month = String(receivedAt.getUTCMonth() + 1).padStart(2, "0");
	const day = String(receivedAt.getUTCDate()).padStart(2, "0");
	return `${RAW_WEBHOOK_PREFIX}${year}/${month}/${day}/${sha256}.json`;
};

/**
 * S3 user-metadata keys on each raw webhook object. These travel with the
 * object, not in the ingest message (ADR §4 C3 additions).
 */
export const RAW_METADATA_KEYS = {
	/** WebhookSource of the route (`meta` | `whatsapp`), the dedupe key prefix. */
	source: "source",
	/** The `X-Hub-Signature-256` header as received. */
	signature: "hub-signature-256",
	/** The `?w=` workspace hint, only when it is a UUID. */
	workspaceHint: "w",
	/** Id of the edge key that matched. */
	edgeKey: "edge-key",
	/** ISO receive time. */
	receivedAt: "received-at",
} as const;
export type RawMetadataKey =
	(typeof RAW_METADATA_KEYS)[keyof typeof RAW_METADATA_KEYS];

/** Route → source, as in the api today (`/webhooks/meta`, `/webhooks/whatsapp`). */
export const WEBHOOK_SOURCES = ["meta", "whatsapp"] as const;
export type WebhookSource = (typeof WEBHOOK_SOURCES)[number];
