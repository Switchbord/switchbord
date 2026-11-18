import type { SQSClientConfig } from "@aws-sdk/client-sqs";
import { QueueConfigError } from "./errors";
import { AWS_REGION_PATTERN } from "./queue-url";

/** Credentials accepted by every SDK v3 client config (identity or provider). */
export type AwsCredentials = NonNullable<SQSClientConfig["credentials"]>;

/** Default per-request bound; receives extend it past their long-poll wait. */
export const DEFAULT_AWS_REQUEST_TIMEOUT_MS = 5000;
const MIN_REQUEST_TIMEOUT_MS = 100;
const MAX_REQUEST_TIMEOUT_MS = 120_000;
const MAX_CONNECTION_TIMEOUT_MS = 3000;

export type AwsClientOptions = {
	readonly region: string;
	readonly credentials?: AwsCredentials;
	readonly requestTimeoutMs?: number;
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

/**
 * Shared SDK client config: explicit region, optional credentials (undefined =
 * SDK default chain: ECS task role, Lambda role) and a request timeout that
 * really aborts (smithy only warns unless throwOnRequestTimeout is set).
 */
export const buildAwsClientConfig = ({
	region,
	credentials,
	requestTimeoutMs,
}: AwsClientOptions) => {
	const timeout = resolveRequestTimeoutMs(requestTimeoutMs);
	return {
		region: assertAwsRegion(region),
		...(credentials ? { credentials } : {}),
		requestHandler: {
			connectionTimeout: Math.min(timeout, MAX_CONNECTION_TIMEOUT_MS),
			requestTimeout: timeout,
			throwOnRequestTimeout: true,
		},
	};
};
