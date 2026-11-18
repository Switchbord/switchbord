import { parseSqsQueueUrl } from "@repo/queue";

/**
 * Lambda environment (ADR Q §5, Appendix A). Read once per container, on the
 * first request; error messages name the variable, never its value.
 */

/** 3 MiB: under Lambda's 6 MB synchronous payload limit even when base64-encoded. */
export const DEFAULT_MAX_BODY_BYTES = 3_145_728;
/** A cap above Lambda's invocation payload limit could never be reached. */
const MAX_BODY_BYTES_LIMIT = 6_291_456;
export const DEFAULT_EDGE_KEYS_TTL_MS = 300_000;
const MIN_EDGE_KEYS_TTL_MS = 1000;
const MAX_EDGE_KEYS_TTL_MS = 3_600_000;
const MAX_SETTING_LENGTH = 2048;

export class IngressConfigError extends Error {
	override name = "IngressConfigError";
}

export type IngressEnv = Readonly<Record<string, string | undefined>>;

export type IngressConfig = {
	/** From INGEST_QUEUE_URL; S3 and Secrets Manager use it too (eu-south-1). */
	readonly region: string;
	readonly queueUrl: string;
	readonly rawBucket: string;
	readonly edgeKeysSecretId: string;
	readonly edgeKeysTtlMs: number;
	readonly maxBodyBytes: number;
};

const required = (name: string, value: string | undefined): string => {
	const trimmed = typeof value === "string" ? value.trim() : "";
	if (!trimmed || trimmed.length > MAX_SETTING_LENGTH) {
		throw new IngressConfigError(`${name} must be set.`);
	}
	return trimmed;
};

const wholeNumber = (
	name: string,
	value: string | undefined,
	fallback: number,
	min: number,
	max: number,
): number => {
	const trimmed = typeof value === "string" ? value.trim() : "";
	if (!trimmed) return fallback;
	const parsed = /^\d{1,10}$/.test(trimmed) ? Number(trimmed) : Number.NaN;
	if (!(parsed >= min && parsed <= max)) {
		throw new IngressConfigError(
			`${name} must be a whole number from ${min} to ${max}.`,
		);
	}
	return parsed;
};

export const readIngressConfig = (env: IngressEnv): IngressConfig => {
	const {
		INGEST_QUEUE_URL,
		INGEST_RAW_BUCKET,
		INGRESS_EDGE_KEYS_SECRET_ARN,
		INGRESS_EDGE_KEYS_TTL_MS,
		INGRESS_MAX_BODY_BYTES,
	} = env;
	const queueUrl = required("INGEST_QUEUE_URL", INGEST_QUEUE_URL);
	// Throws QueueConfigError (shape only, never the value).
	const { region } = parseSqsQueueUrl(queueUrl);
	return {
		region,
		queueUrl,
		rawBucket: required("INGEST_RAW_BUCKET", INGEST_RAW_BUCKET),
		edgeKeysSecretId: required(
			"INGRESS_EDGE_KEYS_SECRET_ARN",
			INGRESS_EDGE_KEYS_SECRET_ARN,
		),
		edgeKeysTtlMs: wholeNumber(
			"INGRESS_EDGE_KEYS_TTL_MS",
			INGRESS_EDGE_KEYS_TTL_MS,
			DEFAULT_EDGE_KEYS_TTL_MS,
			MIN_EDGE_KEYS_TTL_MS,
			MAX_EDGE_KEYS_TTL_MS,
		),
		maxBodyBytes: wholeNumber(
			"INGRESS_MAX_BODY_BYTES",
			INGRESS_MAX_BODY_BYTES,
			DEFAULT_MAX_BODY_BYTES,
			1,
			MAX_BODY_BYTES_LIMIT,
		),
	};
};
