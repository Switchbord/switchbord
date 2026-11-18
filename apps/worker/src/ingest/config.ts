/**
 * BORD-1110 (ADR Q §3.5, §5): settings of the worker ingest consumer, read
 * once at startup.
 *
 * - `WORKER_INGEST` = `off` (default, also when unset or empty) | `sqs`; any
 *   other value throws, so a typo fails the task at boot (ECS circuit breaker)
 *   instead of silently not ingesting.
 * - With `sqs`: `INGEST_QUEUE_URL` (the `sb12-ingest` queue; its region is also
 *   the bucket's), `INGEST_RAW_BUCKET` (S3 bucket name) and
 *   `WORKER_INGEST_CONCURRENCY` (default 4, whole number 1-16).
 *
 * Error messages name the setting and the expected shape, never the value.
 * `@repo/queue` is imported lazily, so with `WORKER_INGEST=off` nothing of the
 * queue package (or the AWS SDK behind its subpaths) is loaded.
 */

export class IngestConfigError extends Error {
	override name = "IngestConfigError";
}

export const INGEST_QUEUE_NAME = "sb12-ingest";
export const DEFAULT_INGEST_CONCURRENCY = 4;
export const MAX_INGEST_CONCURRENCY = 16;

export type IngestMode = "off" | "sqs";

export type SqsIngestConfig = {
	readonly mode: "sqs";
	readonly queueUrl: string;
	/** Region of the queue URL; the raw bucket lives in the same region. */
	readonly region: string;
	readonly bucket: string;
	readonly concurrency: number;
};

export type IngestConfig = { readonly mode: "off" } | SqsIngestConfig;

export type IngestEnv = Readonly<Record<string, string | undefined>>;

/** `WORKER_INGEST`: `off` (default) or `sqs`; anything else throws. */
export const parseIngestMode = (env: IngestEnv): IngestMode => {
	const raw = env.WORKER_INGEST?.trim() ?? "";
	if (raw === "" || raw === "off") return "off";
	if (raw === "sqs") return "sqs";
	throw new IngestConfigError("WORKER_INGEST must be off or sqs.");
};

const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const IPV4_LIKE = /^\d{1,3}(\.\d{1,3}){3}$/;

/** S3 general purpose bucket naming rules. */
export const isS3BucketName = (value: string): boolean =>
	BUCKET_NAME.test(value) &&
	!value.includes("..") &&
	!value.includes(".-") &&
	!value.includes("-.") &&
	!IPV4_LIKE.test(value) &&
	!value.startsWith("xn--") &&
	!value.startsWith("sthree-") &&
	!value.endsWith("-s3alias") &&
	!value.endsWith("--ol-s3");

const parseConcurrency = (raw: string | undefined): number => {
	const value = raw?.trim() ?? "";
	if (value === "") return DEFAULT_INGEST_CONCURRENCY;
	const parsed = /^\d{1,2}$/.test(value) ? Number(value) : Number.NaN;
	if (!(parsed >= 1 && parsed <= MAX_INGEST_CONCURRENCY)) {
		throw new IngestConfigError(
			`WORKER_INGEST_CONCURRENCY must be a whole number from 1 to ${MAX_INGEST_CONCURRENCY}.`,
		);
	}
	return parsed;
};

/** Reads and validates the ingest settings. Throws IngestConfigError. */
export const parseIngestConfig = async (
	env: IngestEnv = process.env,
): Promise<IngestConfig> => {
	if (parseIngestMode(env) === "off") return { mode: "off" };

	const queueUrl = env.INGEST_QUEUE_URL?.trim() ?? "";
	if (queueUrl === "") {
		throw new IngestConfigError(
			"INGEST_QUEUE_URL is required when WORKER_INGEST=sqs.",
		);
	}
	const { parseSqsQueueUrl } = await import("@repo/queue");
	let parts: { readonly region: string; readonly name: string };
	try {
		parts = parseSqsQueueUrl(queueUrl);
	} catch {
		throw new IngestConfigError(
			`INGEST_QUEUE_URL must look like https://sqs.<region>.amazonaws.com/<12-digit account>/${INGEST_QUEUE_NAME}.`,
		);
	}
	if (parts.name !== INGEST_QUEUE_NAME) {
		throw new IngestConfigError(
			`INGEST_QUEUE_URL must name the ${INGEST_QUEUE_NAME} queue.`,
		);
	}

	const bucket = env.INGEST_RAW_BUCKET?.trim() ?? "";
	if (bucket === "") {
		throw new IngestConfigError(
			"INGEST_RAW_BUCKET is required when WORKER_INGEST=sqs.",
		);
	}
	if (!isS3BucketName(bucket)) {
		throw new IngestConfigError(
			"INGEST_RAW_BUCKET must be an S3 bucket name (3-63 lowercase letters, digits, dots, hyphens).",
		);
	}

	return {
		mode: "sqs",
		queueUrl,
		region: parts.region,
		bucket,
		concurrency: parseConcurrency(env.WORKER_INGEST_CONCURRENCY),
	};
};
