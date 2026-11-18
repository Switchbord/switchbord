/**
 * BORD-1110 RED stub: deletes every message and writes nothing. Replaced by
 * the real processor in the next commit.
 */
import type { RawWebhookStore } from "@repo/queue/raw-store";
import type { SqsReceivedMessage } from "@repo/queue/sqs";
import type { IngestLogSink } from "./log";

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

export type IngestResult = {
	readonly outcome: IngestOutcome;
	readonly delete: boolean;
};

export type IngestProcessorDeps = {
	readonly store: Pick<RawWebhookStore, "get">;
	readonly log?: IngestLogSink;
	readonly now?: () => number;
	readonly newTraceId?: () => string;
};

export const createIngestProcessor =
	(_deps: IngestProcessorDeps) =>
	async (_message: SqsReceivedMessage): Promise<IngestResult> => ({
		outcome: "recorded",
		delete: true,
	});
