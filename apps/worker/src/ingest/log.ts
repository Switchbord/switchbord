/**
 * BORD-1110: structured ingest log lines (ADR Q Appendix B). One JSON object
 * per line with an `event` from QUEUE_LOG_EVENTS; the CloudWatch metric filter
 * on `/sb12/worker` matches the literal `ingest.signature_mismatch`.
 *
 * Callers pass only safe fields: outcome, stage, reason, source, the first 12
 * hex of the body hash, ids (UUIDs, edge key id), counts and error names. Never
 * the body, a signature, a secret, a phone number id, a WABA id or a query string.
 */
import type { QueueLogEvent } from "@repo/queue";

export type IngestLogLevel = "info" | "warn" | "error";

export type IngestLogRecord = {
	readonly event: QueueLogEvent;
	readonly [field: string]: unknown;
};

export type IngestLogSink = (
	level: IngestLogLevel,
	record: IngestLogRecord,
) => void;

export const emitIngestLog: IngestLogSink = (level, record) => {
	const line = JSON.stringify({ level, ...record });
	if (level === "error") {
		console.error(line);
	} else if (level === "warn") {
		console.warn(line);
	} else {
		console.log(line);
	}
};

export const errorName = (error: unknown): string =>
	error instanceof Error
		? error.name
		: typeof error === "object" && error !== null
			? String((error as { name?: unknown }).name ?? "UnknownError")
			: "UnknownError";

/**
 * The error message with quoted values, long digit runs (phone/WABA ids) and
 * long hex runs (hashes, signatures) masked, at most 200 characters. Our own
 * adapter errors ("workspaceId could not be resolved") stay readable.
 */
export const safeErrorMessage = (error: unknown): string => {
	const message =
		error instanceof Error
			? error.message
			: typeof error === "string"
				? error
				: "";
	return message
		.replace(/"[^"]*"|'[^']*'|`[^`]*`/g, '"…"')
		.replace(/[0-9a-f]{16,}/gi, "#")
		.replace(/\d{6,}/g, "#")
		.slice(0, 200);
};
