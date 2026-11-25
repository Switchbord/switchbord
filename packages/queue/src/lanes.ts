/**
 * C3 doorbell lanes and the lane classifier (ADR Q §3.1).
 *
 * A doorbell must reach a worker loop that can claim its job, so the realtime
 * predicate mirrors `claim_next_realtime_outbox_job_leased`
 * (supabase/migrations/20261116120001_outbox_fenced_leases.sql:170-194) on the
 * payload as Postgres stores it (the JSON that supabase-js serialises). A drift
 * test in lanes.test.ts fails when the newest migration changes that predicate.
 * The lane names are the planned BORD-1091 lanes (ADR §3.7), so queues and
 * producers survive the move to an `outbox_jobs.lane` column.
 */
export const DOORBELL_LANES = ["realtime", "status", "bulk", "ai"] as const;
export type DoorbellLane = (typeof DOORBELL_LANES)[number];

/** The worker's slow, loop-occupying job types (apps/worker/src/worker.ts SLOW_OUTBOX_JOB_TYPES). */
export const AI_LANE_JOB_TYPES = [
	"connector.draft_run",
	"connector.proactive_draft",
	"agent.run",
	"campaign.responder.draft",
	"audio.transcribe",
] as const;

export type DoorbellLaneInput = {
	readonly jobType: string;
	readonly payload?: unknown;
};

const AI_JOB_TYPES: ReadonlySet<string> = new Set(AI_LANE_JOB_TYPES);
const STATUS_JOB_TYPES: ReadonlySet<string> = new Set([
	"process_webhook_event",
	"webhook.replay",
]);
/** `process_webhook_event` topics the realtime picker claims (its SQL `in (...)` list). */
export const REALTIME_WEBHOOK_TOPICS = [
	"messages",
	"user_preferences",
] as const;

const REALTIME_TOPICS: ReadonlySet<string> = new Set(REALTIME_WEBHOOK_TOPICS);
const CAMPAIGN_MARKER_KEYS = [
	"campaignId",
	"campaignRecipientId",
	"batchKey",
] as const;

/** `->>` text of a JSON object or array: never equal to the bare words compared below. */
const JSON_CONTAINER_TEXT = "{json}";

/** What `JSON.stringify` stores for `value` under `key`; `undefined` when it drops it. */
const storedValue = (value: unknown, key: string): unknown => {
	let current = value;
	if (
		current !== null &&
		(typeof current === "object" || typeof current === "bigint") &&
		typeof (current as { toJSON?: unknown }).toJSON === "function"
	) {
		current = (current as { toJSON: (key: string) => unknown }).toJSON(key);
	}
	if (current instanceof Number) return Number(current);
	if (current instanceof String) return String(current);
	if (current instanceof Boolean) return current.valueOf();
	if (
		current === undefined ||
		typeof current === "function" ||
		typeof current === "symbol"
	) {
		return undefined;
	}
	return current;
};

/** The stored payload when it is a JSON object (`?` and `->>` only match object keys). */
const storedObject = (payload: unknown): Record<string, unknown> | null => {
	const value = storedValue(payload, "");
	return value !== null && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;
};

const isStoredKey = (object: Record<string, unknown>, key: string): boolean =>
	Object.prototype.propertyIsEnumerable.call(object, key);

/** Postgres `payload ? key`: the key exists, whatever its value (JSON null included). */
const hasStoredKey = (object: Record<string, unknown>, key: string): boolean =>
	isStoredKey(object, key) && storedValue(object[key], key) !== undefined;

/** Postgres `payload->>key`: the value's text, `null` for JSON null or a missing key. */
const storedText = (
	object: Record<string, unknown>,
	key: string,
): string | null => {
	if (!isStoredKey(object, key)) return null;
	const value = storedValue(object[key], key);
	switch (typeof value) {
		case "string":
			return value;
		case "number":
			return Number.isFinite(value) ? String(value) : null; // NaN/±Infinity → JSON null
		case "boolean":
		case "bigint":
			return String(value);
		case "object":
			return value === null ? null : JSON_CONTAINER_TEXT;
		default:
			return null;
	}
};

const isRealtimeJob = (jobType: string, payload: unknown): boolean => {
	try {
		switch (jobType) {
			case "process_webhook_event": {
				const object = storedObject(payload);
				const topic = object ? storedText(object, "topic") : null;
				return topic !== null && REALTIME_TOPICS.has(topic);
			}
			case "message.dispatch": {
				const object = storedObject(payload);
				// Both SQL branches need `payload->>'sendMode'` to be non-null.
				const sendMode = object ? storedText(object, "sendMode") : null;
				if (object === null || sendMode === null) return false;
				if (sendMode !== "template") return true;
				const campaignMarked =
					CAMPAIGN_MARKER_KEYS.some((key) => hasStoredKey(object, key)) ||
					// lower() in en_US.utf8 folds U+0130 (İ) to a plain i; JS gives
					// i + U+0307, so map it first. macroTag values are set by our code.
					(storedText(object, "macroTag") ?? "")
						.replaceAll("\u0130", "i")
						.toLowerCase() === "campaign";
				return !campaignMarked;
			}
			case "message.reaction.dispatch":
				return true;
			default:
				return false;
		}
	} catch {
		// A payload that cannot be read cannot be serialised either, so no job
		// row exists for it; fall back to the job-type lanes.
		return false;
	}
};

/**
 * The lane whose loops can claim this job:
 * - `realtime`: what the realtime picker claims (inbound `messages` /
 *   `user_preferences` webhooks, operator sends and non-campaign templates,
 *   reactions);
 * - `ai`: the worker's slow job types;
 * - `status`: other `process_webhook_event` topics and `webhook.replay`;
 * - `bulk`: everything else (campaigns, imports, journeys, CAPI, CTWA,
 *   template sync, emarsys, unknown types).
 * Priority plays no part. Never throws.
 */
export const doorbellLaneFor = ({
	jobType,
	payload,
}: DoorbellLaneInput): DoorbellLane => {
	if (isRealtimeJob(jobType, payload)) return "realtime";
	if (AI_JOB_TYPES.has(jobType)) return "ai";
	if (STATUS_JOB_TYPES.has(jobType)) return "status";
	return "bulk";
};
