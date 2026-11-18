import type { SQSClientConfig } from "@aws-sdk/client-sqs";
import { QueueConfigError } from "./errors";
import { AWS_REGION_PATTERN } from "./queue-url";

/** Credentials accepted by every SDK v3 client config (identity or provider). */
export type AwsCredentials = NonNullable<SQSClientConfig["credentials"]>;

/**
 * Default bound for ONE SDK attempt. The SDK retries, so one call can take up
 * to `maxAttempts × requestTimeoutMs` plus the retry backoff; pass `signal`
 * (e.g. `AbortSignal.timeout(ms)`) for a hard deadline. Receives raise the
 * per-attempt bound past their long-poll wait.
 */
export const DEFAULT_AWS_REQUEST_TIMEOUT_MS = 5000;
/** Default attempts per call (first try + retries): the SDK's standard 3. */
export const DEFAULT_AWS_MAX_ATTEMPTS = 3;
const MIN_REQUEST_TIMEOUT_MS = 100;
const MAX_REQUEST_TIMEOUT_MS = 120_000;
const MAX_CONNECTION_TIMEOUT_MS = 3000;
const MIN_MAX_ATTEMPTS = 1;
const MAX_MAX_ATTEMPTS = 5;

export type AwsClientOptions = {
	readonly region: string;
	readonly credentials?: AwsCredentials;
	/**
	 * Per attempt (default 5000 ms). One call can take up to
	 * `maxAttempts × requestTimeoutMs` plus backoff; pass `signal` (e.g.
	 * `AbortSignal.timeout(ms)`) for a hard deadline.
	 */
	readonly requestTimeoutMs?: number;
	/** Attempts per call, a whole number from 1 to 5 (default 3; 1 = no retry). */
	readonly maxAttempts?: number;
};

/** The region must be explicit (from the queue URL or the bucket config), never AWS_REGION. */
export const assertAwsRegion = (region: unknown): string => {
	if (typeof region !== "string" || !AWS_REGION_PATTERN.test(region)) {
		throw new QueueConfigError(
			"AWS region must look like eu-south-1 and come from the queue URL or an explicit setting, never from AWS_REGION.",
		);
	}
	return region;
};

export const resolveRequestTimeoutMs = (value: number | undefined): number => {
	const timeout = value ?? DEFAULT_AWS_REQUEST_TIMEOUT_MS;
	if (
		!Number.isInteger(timeout) ||
		timeout < MIN_REQUEST_TIMEOUT_MS ||
		timeout > MAX_REQUEST_TIMEOUT_MS
	) {
		throw new QueueConfigError(
			`requestTimeoutMs must be a whole number of milliseconds between ${MIN_REQUEST_TIMEOUT_MS} and ${MAX_REQUEST_TIMEOUT_MS}.`,
		);
	}
	return timeout;
};

export const resolveMaxAttempts = (value: number | undefined): number => {
	const attempts = value ?? DEFAULT_AWS_MAX_ATTEMPTS;
	if (
		!Number.isInteger(attempts) ||
		attempts < MIN_MAX_ATTEMPTS ||
		attempts > MAX_MAX_ATTEMPTS
	) {
		throw new QueueConfigError(
			`maxAttempts must be a whole number from ${MIN_MAX_ATTEMPTS} to ${MAX_MAX_ATTEMPTS}.`,
		);
	}
	return attempts;
};

/**
 * Shared SDK client config: explicit region, optional credentials (undefined =
 * SDK default chain: ECS task role, Lambda role), a per-attempt request
 * timeout that really aborts (smithy only warns unless throwOnRequestTimeout
 * is set) and an explicit attempt count, so AWS_MAX_ATTEMPTS or a profile's
 * max_attempts cannot loosen the bound. One call can take up to
 * `maxAttempts × requestTimeoutMs` plus the SDK's retry backoff; pass
 * `signal` (e.g. `AbortSignal.timeout(ms)`) for a hard deadline.
 */
export const buildAwsClientConfig = ({
	region,
	credentials,
	requestTimeoutMs,
	maxAttempts,
}: AwsClientOptions) => {
	const timeout = resolveRequestTimeoutMs(requestTimeoutMs);
	return {
		region: assertAwsRegion(region),
		...(credentials ? { credentials } : {}),
		maxAttempts: resolveMaxAttempts(maxAttempts),
		requestHandler: {
			connectionTimeout: Math.min(timeout, MAX_CONNECTION_TIMEOUT_MS),
			requestTimeout: timeout,
			throwOnRequestTimeout: true,
		},
	};
};
