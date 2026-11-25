/**
 * @repo/queue: the C3 queue and ingress contract (ADR Q §3.1).
 *
 * This entry point is pure (no AWS SDK, no `node:` imports), so producers in
 * any runtime can import it. The AWS transport lives in the subpaths
 * `@repo/queue/sqs`, `@repo/queue/raw-store` and `@repo/queue/edge-keys`; the
 * Meta HMAC helpers in `@repo/queue/meta`.
 */
export { QueueConfigError } from "./errors";
export {
	AI_LANE_JOB_TYPES,
	DOORBELL_LANES,
	type DoorbellLane,
	type DoorbellLaneInput,
	doorbellLaneFor,
	REALTIME_WEBHOOK_TOPICS,
} from "./lanes";
export {
	INGRESS_REJECT_REASONS,
	type IngressRejectReason,
	QUEUE_LOG_EVENTS,
	type QueueLogEvent,
} from "./log-events";
export {
	buildRawWebhookKey,
	type DoorbellMessage,
	doorbellMessageSchema,
	type IngestMessage,
	ingestMessageSchema,
	MAX_QUEUE_MESSAGE_CHARS,
	parseDoorbellMessage,
	parseIngestMessage,
	RAW_METADATA_KEYS,
	RAW_WEBHOOK_PREFIX,
	type RawMetadataKey,
	WEBHOOK_SOURCES,
	type WebhookSource,
} from "./messages";
export {
	DOORBELL_LANE_PLACEHOLDER,
	parseSqsQueueUrl,
	resolveDoorbellQueueUrl,
	type SqsQueueUrlParts,
} from "./queue-url";
