import {
	DeleteMessageBatchCommand,
	type DeleteMessageBatchCommandOutput,
	ReceiveMessageCommand,
	type ReceiveMessageCommandOutput,
	SendMessageCommand,
	type SendMessageCommandOutput,
	SQSClient,
} from "@aws-sdk/client-sqs";
import {
	type AwsCredentials,
	assertAwsRegion,
	buildAwsClientConfig,
	resolveMaxAttempts,
	resolveRequestTimeoutMs,
} from "./aws-config";
import { QueueConfigError } from "./errors";
import { parseSqsQueueUrl } from "./queue-url";

/**
 * SQS transport for the C3 doorbell and ingest queues (ADR Q §3.1, §3.3).
 * Only the producers and consumers that are switched on import this subpath,
 * so with every flag off no SDK is loaded.
 */

export type SqsRequestOptions = {
	readonly abortSignal?: AbortSignal;
	readonly requestTimeout?: number;
};

/** The slice of SQSClient the transport uses (inject a fake in tests). */
export type SqsClientLike = {
	send(
		command:
			| SendMessageCommand
			| ReceiveMessageCommand
			| DeleteMessageBatchCommand,
		options?: SqsRequestOptions,
	): Promise<unknown>;
};

export type SqsSendOptions = {
	/** 0-900 s (SQS DelaySeconds). */
	readonly delaySeconds?: number;
	readonly signal?: AbortSignal;
};

export type SqsReceiveOptions = {
	/** Long-poll wait, 0-20 s. */
	readonly waitSeconds: number;
	/** 1-10 messages. */
	readonly max: number;
	/** 0-43200 s; the queue default when omitted. */
	readonly visibilityTimeout?: number;
	readonly signal?: AbortSignal;
};

export type SqsReceivedMessage = {
	readonly messageId: string;
	readonly receiptHandle: string;
	readonly body: string;
	/** ApproximateReceiveCount (1 on the first delivery). */
	readonly receiveCount: number;
};

export type SqsTransport = {
	readonly region: string;
	send(
		url: string,
		body: string,
		options?: SqsSendOptions,
	): Promise<{ readonly messageId: string | null }>;
	receive(
		url: string,
		options: SqsReceiveOptions,
	): Promise<SqsReceivedMessage[]>;
	/**
	 * Deletes in batches of 10. Entries SQS reports as failed come back in
	 * `failed` (their receipt handles); a request-level error is thrown.
	 */
	deleteBatch(
		url: string,
		receiptHandles: readonly string[],
		options?: { readonly signal?: AbortSignal },
	): Promise<{ readonly failed: string[] }>;
};

export type SqsTransportOptions = {
	/** The queues' region: take it from parseSqsQueueUrl, never AWS_REGION. */
	readonly region: string;
	/** Omit for the SDK default chain (ECS task role, Lambda role). */
	readonly credentials?: AwsCredentials;
	/**
	 * Bound for ONE attempt of a send or delete (default 5000 ms). The SDK
	 * retries, so a call can take up to `maxAttempts × requestTimeoutMs` plus
	 * backoff; pass `signal` (e.g. `AbortSignal.timeout(ms)`) for a hard
	 * deadline. Receives raise the per-attempt bound to their wait + 5 s.
	 */
	readonly requestTimeoutMs?: number;
	/** Attempts per call, a whole number from 1 to 5 (default 3, the SDK standard; 1 = no retry). */
	readonly maxAttempts?: number;
	/** A pre-built client: it brings its own timeouts and attempts. */
	readonly client?: SqsClientLike;
};

const MAX_MESSAGE_BYTES = 262_144;
const MAX_DELAY_SECONDS = 900;
const MAX_WAIT_SECONDS = 20;
const MAX_RECEIVE_BATCH = 10;
const MAX_VISIBILITY_SECONDS = 43_200;
const DELETE_BATCH_SIZE = 10;
/** A long poll may legitimately take its whole wait; give the response time on top. */
const RECEIVE_TIMEOUT_MARGIN_MS = 5000;

const assertWholeNumber = (
	name: string,
	value: unknown,
	min: number,
	max: number,
): number => {
	if (
		typeof value !== "number" ||
		!Number.isInteger(value) ||
		value < min ||
		value > max
	) {
		throw new RangeError(
			`${name} must be a whole number from ${min} to ${max}.`,
		);
	}
	return value;
};

const requestOptions = (
	signal: AbortSignal | undefined,
	requestTimeout?: number,
): SqsRequestOptions => ({
	...(signal ? { abortSignal: signal } : {}),
	...(requestTimeout ? { requestTimeout } : {}),
});

const parseReceiveCount = (value: string | undefined): number => {
	const count = Number.parseInt(value ?? "", 10);
	return Number.isInteger(count) && count > 0 ? count : 1;
};

export const createSqsTransport = ({
	region,
	credentials,
	requestTimeoutMs,
	maxAttempts,
	client,
}: SqsTransportOptions): SqsTransport => {
	const queueRegion = assertAwsRegion(region);
	const timeoutMs = resolveRequestTimeoutMs(requestTimeoutMs);
	const attempts = resolveMaxAttempts(maxAttempts);
	const sqs: SqsClientLike =
		client ??
		(() => {
			const sdk = new SQSClient(
				buildAwsClientConfig({
					region: queueRegion,
					credentials,
					requestTimeoutMs: timeoutMs,
					maxAttempts: attempts,
				}),
			);
			return {
				send: (command, options) => sdk.send(command as never, options),
			};
		})();

	const assertQueue = (url: string) => {
		if (parseSqsQueueUrl(url).region !== queueRegion) {
			throw new QueueConfigError(
				"The queue URL is in another region than the transport; create the transport with the region from the queue URL.",
			);
		}
	};

	return {
		region: queueRegion,

		async send(url, body, { delaySeconds, signal } = {}) {
			assertQueue(url);
			if (
				typeof body !== "string" ||
				body.length === 0 ||
				Buffer.byteLength(body, "utf8") > MAX_MESSAGE_BYTES
			) {
				throw new RangeError(
					`Message body must be a non-empty string of at most ${MAX_MESSAGE_BYTES} bytes.`,
				);
			}
			if (delaySeconds !== undefined) {
				assertWholeNumber("delaySeconds", delaySeconds, 0, MAX_DELAY_SECONDS);
			}
			const output = (await sqs.send(
				new SendMessageCommand({
					QueueUrl: url,
					MessageBody: body,
					...(delaySeconds !== undefined ? { DelaySeconds: delaySeconds } : {}),
				}),
				requestOptions(signal),
			)) as SendMessageCommandOutput | undefined;
			return { messageId: output?.MessageId ?? null };
		},

		async receive(url, { waitSeconds, max, visibilityTimeout, signal }) {
			assertQueue(url);
			assertWholeNumber("waitSeconds", waitSeconds, 0, MAX_WAIT_SECONDS);
			assertWholeNumber("max", max, 1, MAX_RECEIVE_BATCH);
			if (visibilityTimeout !== undefined) {
				assertWholeNumber(
					"visibilityTimeout",
					visibilityTimeout,
					0,
					MAX_VISIBILITY_SECONDS,
				);
			}
			const output = (await sqs.send(
				new ReceiveMessageCommand({
					QueueUrl: url,
					MaxNumberOfMessages: max,
					WaitTimeSeconds: waitSeconds,
					...(visibilityTimeout !== undefined
						? { VisibilityTimeout: visibilityTimeout }
						: {}),
					MessageSystemAttributeNames: ["ApproximateReceiveCount"],
				}),
				requestOptions(
					signal,
					Math.max(timeoutMs, waitSeconds * 1000 + RECEIVE_TIMEOUT_MARGIN_MS),
				),
			)) as ReceiveMessageCommandOutput | undefined;
			return (output?.Messages ?? []).flatMap((message) =>
				message.ReceiptHandle
					? [
							{
								messageId: message.MessageId ?? "",
								receiptHandle: message.ReceiptHandle,
								body: message.Body ?? "",
								receiveCount: parseReceiveCount(
									message.Attributes?.ApproximateReceiveCount,
								),
							},
						]
					: [],
			);
		},

		async deleteBatch(url, receiptHandles, { signal } = {}) {
			assertQueue(url);
			if (
				!Array.isArray(receiptHandles) ||
				receiptHandles.some(
					(handle) => typeof handle !== "string" || handle.length === 0,
				)
			) {
				throw new RangeError("receiptHandles must be non-empty strings.");
			}
			const failed: string[] = [];
			for (
				let start = 0;
				start < receiptHandles.length;
				start += DELETE_BATCH_SIZE
			) {
				const chunk = receiptHandles.slice(start, start + DELETE_BATCH_SIZE);
				const output = (await sqs.send(
					new DeleteMessageBatchCommand({
						QueueUrl: url,
						Entries: chunk.map((ReceiptHandle, index) => ({
							Id: String(index),
							ReceiptHandle,
						})),
					}),
					requestOptions(signal),
				)) as DeleteMessageBatchCommandOutput | undefined;
				for (const entry of output?.Failed ?? []) {
					const handle = chunk[Number(entry.Id)];
					if (handle !== undefined) failed.push(handle);
				}
			}
			return { failed };
		},
	};
};

/** STS session name and length for the Vercel OIDC role `sb12-vercel-outbox`. */
export const OUTBOX_ROLE_SESSION_NAME = "sb12-vercel-outbox";
export const OUTBOX_ROLE_SESSION_SECONDS = 3600;
const ROLE_ARN_PATTERN =
	/^arn:aws[a-z-]*:iam::\d{12}:role\/[\w+=,.@/-]{1,512}$/;

export type QueueCredentialEnv = {
	readonly OUTBOX_DOORBELL_AWS_ROLE_ARN?: string | null;
	/** Vercel sets VERCEL=1. */
	readonly VERCEL?: string | null;
};

export type QueueCredentialIdentity = {
	readonly accessKeyId: string;
	readonly secretAccessKey: string;
	readonly sessionToken?: string;
	readonly expiration?: Date;
};
export type QueueCredentialProvider = () => Promise<QueueCredentialIdentity>;

/** Bounds for the STS exchange, which runs in its own client outside any per-call `signal`. */
export type QueueCredentialOptions = {
	/** Per STS attempt (default 5000 ms). */
	readonly requestTimeoutMs?: number;
	/** STS attempts, a whole number from 1 to 5 (default 3). */
	readonly maxAttempts?: number;
};

/**
 * Credentials for the doorbell publisher, gated like packages/storage:
 * - on Vercel (VERCEL=1) with OUTBOX_DOORBELL_AWS_ROLE_ARN: a provider that
 *   exchanges the function's OIDC token for the role (lazy import of
 *   `@vercel/oidc-aws-credentials-provider`; STS in the queue region, never
 *   the function region Vercel puts in AWS_REGION). The SDK caches the
 *   session and refreshes it before expiry.
 * - otherwise `undefined`: the SDK default chain (ECS task role, Lambda
 *   role). Outside Vercel a role ARN is ignored, so a stray env value can
 *   never move the worker off its task role.
 * An invalid ARN on Vercel is a QueueConfigError.
 *
 * The STS client gets the same per-attempt timeout and attempt count as the
 * queue clients (`options`, defaults 5000 ms × 3), so the exchange costs at
 * most `maxAttempts × requestTimeoutMs` plus backoff. A per-call `signal`
 * does not reach it: race the call against your own deadline if needed.
 */
export const resolveQueueCredentials = (
	env: QueueCredentialEnv,
	region: string,
	options: QueueCredentialOptions = {},
): QueueCredentialProvider | undefined => {
	if (env.VERCEL !== "1") return undefined;
	const roleArn = env.OUTBOX_DOORBELL_AWS_ROLE_ARN?.trim() ?? "";
	if (!roleArn) return undefined;
	if (!ROLE_ARN_PATTERN.test(roleArn)) {
		throw new QueueConfigError(
			"OUTBOX_DOORBELL_AWS_ROLE_ARN must be an IAM role ARN (arn:aws:iam::<12-digit account>:role/<name>).",
		);
	}
	const clientConfig = buildAwsClientConfig({
		region,
		requestTimeoutMs: options.requestTimeoutMs,
		maxAttempts: options.maxAttempts,
	});
	return async () => {
		try {
			const { awsCredentialsProvider } = await import(
				"@vercel/oidc-aws-credentials-provider"
			);
			return await awsCredentialsProvider({
				roleArn,
				roleSessionName: OUTBOX_ROLE_SESSION_NAME,
				durationSeconds: OUTBOX_ROLE_SESSION_SECONDS,
				clientConfig,
			})();
		} catch (error) {
			// Fail closed but visibly: error name and message only, never a token.
			console.error(
				"[queue] vercel-oidc: role session request failed:",
				error instanceof Error
					? `${error.name}: ${error.message}`
					: "unknown error",
			);
			throw error;
		}
	};
};
