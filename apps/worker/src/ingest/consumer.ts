/**
 * BORD-1110 (ADR Q §3.5): the SQS ingest loop.
 *
 * Long-polls `sb12-ingest` (WaitTimeSeconds 20, at most the free slots and at
 * most 10 per receive), runs up to `concurrency` messages at once and deletes a
 * message only when the processor says so. Everything else is left for
 * redelivery: the queue's visibility timeout is 120 s and maxReceiveCount 5
 * moves it to `sb12-ingest-dlq` (alarm). Receive errors back off 1 s → 30 s
 * with jitter. Shutdown aborts the long poll (the AbortError is the shutdown,
 * not a failure), stops receiving and waits for in-flight messages up to the
 * grace period; unfinished ones are simply not deleted.
 *
 * Clients are created once per process: `createSqsTransport({ region })` and
 * `createRawWebhookStore({ bucket, region })` with the SDK default credential
 * chain (the ECS task role). Only `start.ts` imports this module, and only when
 * WORKER_INGEST=sqs.
 */
import { createRawWebhookStore } from "@repo/queue/raw-store";
import {
	createSqsTransport,
	type SqsReceivedMessage,
	type SqsTransport,
} from "@repo/queue/sqs";
import type { DrainResult } from "../shutdown";
import type { SqsIngestConfig } from "./config";
import {
	emitIngestLog,
	errorName,
	type IngestLogSink,
	safeErrorMessage,
} from "./log";
import { createIngestProcessor, type IngestResult } from "./processor";

export const INGEST_WAIT_SECONDS = 20;
export const MAX_RECEIVE_BATCH = 10;
export const RECEIVE_BACKOFF_MIN_MS = 1000;
export const RECEIVE_BACKOFF_MAX_MS = 30_000;

export type IngestConsumerHandle = {
	/** Stop receiving and abort the pending long poll; in-flight messages finish. */
	readonly stop: () => void;
	/** stop(), then wait up to `graceMs` for in-flight messages. */
	readonly shutdown: (graceMs: number) => Promise<DrainResult>;
	readonly inFlightCount: () => number;
};

export type IngestConsumerDeps = {
	readonly transport: Pick<SqsTransport, "receive" | "deleteBatch">;
	readonly queueUrl: string;
	readonly concurrency: number;
	readonly processMessage: (
		message: SqsReceivedMessage,
	) => Promise<IngestResult>;
	readonly log?: IngestLogSink;
	/** Resolves after `ms`, or early when `signal` aborts. */
	readonly sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
	readonly random?: () => number;
};

const abortableSleep = (ms: number, signal: AbortSignal): Promise<void> =>
	new Promise((resolve) => {
		if (signal.aborted) {
			resolve();
			return;
		}
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			resolve();
		};
		signal.addEventListener("abort", onAbort, { once: true });
	});

const isAbortError = (error: unknown): boolean =>
	errorName(error) === "AbortError";

/** 1 s, 2 s, 4 s … capped at 30 s, each with up to +50 % jitter (still ≤ 30 s). */
export const receiveBackoffMs = (failures: number, random: () => number) => {
	const base = Math.min(
		RECEIVE_BACKOFF_MAX_MS,
		RECEIVE_BACKOFF_MIN_MS * 2 ** Math.max(0, failures - 1),
	);
	return Math.min(
		RECEIVE_BACKOFF_MAX_MS,
		Math.round(base * (1 + Math.min(1, Math.max(0, random())) / 2)),
	);
};

export const createIngestConsumer = (
	deps: IngestConsumerDeps,
): IngestConsumerHandle => {
	const log = deps.log ?? emitIngestLog;
	const sleep = deps.sleep ?? abortableSleep;
	const random = deps.random ?? Math.random;
	const abort = new AbortController();
	const inFlight = new Set<Promise<void>>();
	let stopping = false;

	const stopped = new Promise<void>((resolve) => {
		abort.signal.addEventListener("abort", () => resolve(), { once: true });
	});

	const handleMessage = async (message: SqsReceivedMessage) => {
		let result: IngestResult;
		try {
			result = await deps.processMessage(message);
		} catch (error) {
			// The processor never throws; if it ever does, keep the message.
			log("error", {
				event: "ingest.failed",
				outcome: "transient_error",
				stage: "process",
				action: "keep",
				receiveCount: message.receiveCount,
				error: errorName(error),
				errorDetail: safeErrorMessage(error),
			});
			return;
		}
		if (!result.delete) return;
		try {
			// No abort signal: a message that finished during the drain is
			// still deleted, so it is not redelivered.
			const { failed } = await deps.transport.deleteBatch(deps.queueUrl, [
				message.receiptHandle,
			]);
			if (failed.length > 0) {
				log("warn", {
					event: "ingest.failed",
					outcome: result.outcome,
					stage: "delete",
					receiveCount: message.receiveCount,
				});
			}
		} catch (error) {
			// Redelivery is harmless: the dedupe key makes the replay a no-op.
			log("warn", {
				event: "ingest.failed",
				outcome: result.outcome,
				stage: "delete",
				receiveCount: message.receiveCount,
				error: errorName(error),
			});
		}
	};

	const loop = async () => {
		let failures = 0;
		while (!stopping) {
			const free = deps.concurrency - inFlight.size;
			if (free <= 0) {
				await Promise.race([...inFlight, stopped]);
				continue;
			}
			let messages: SqsReceivedMessage[];
			try {
				messages = await deps.transport.receive(deps.queueUrl, {
					waitSeconds: INGEST_WAIT_SECONDS,
					max: Math.min(free, MAX_RECEIVE_BATCH),
					signal: abort.signal,
				});
				failures = 0;
			} catch (error) {
				if (stopping || abort.signal.aborted || isAbortError(error)) break;
				failures += 1;
				const delayMs = receiveBackoffMs(failures, random);
				log("warn", {
					event: "ingest.failed",
					stage: "receive",
					error: errorName(error),
					errorDetail: safeErrorMessage(error),
					consecutiveFailures: failures,
					retryInMs: delayMs,
				});
				await sleep(delayMs, abort.signal);
				continue;
			}
			for (const message of messages) {
				const task: Promise<void> = handleMessage(message).finally(() => {
					inFlight.delete(task);
				});
				inFlight.add(task);
			}
		}
	};

	const done = loop().catch((error) => {
		log("error", {
			event: "ingest.failed",
			stage: "loop",
			error: errorName(error),
			errorDetail: safeErrorMessage(error),
		});
	});

	const stop = () => {
		stopping = true;
		abort.abort();
	};

	return {
		stop,
		inFlightCount: () => inFlight.size,
		shutdown: async (graceMs) => {
			stop();
			let timer: ReturnType<typeof setTimeout> | undefined;
			const deadline = new Promise<"timeout">((resolve) => {
				timer = setTimeout(() => resolve("timeout"), Math.max(0, graceMs));
			});
			try {
				const loopExit = await Promise.race([
					done.then(() => "stopped" as const),
					deadline,
				]);
				if (loopExit === "timeout") {
					return { drained: false, inFlight: inFlight.size };
				}
				if (inFlight.size === 0) return { drained: true, inFlight: 0 };
				const drained = await Promise.race([
					Promise.allSettled([...inFlight]).then(() => "drained" as const),
					deadline,
				]);
				return drained === "drained"
					? { drained: true, inFlight: 0 }
					: { drained: false, inFlight: inFlight.size };
			} finally {
				clearTimeout(timer);
			}
		},
	};
};

/** Production wiring: real SQS + S3 clients (default credential chain), created once. */
export const startIngestConsumer = (
	config: SqsIngestConfig,
): IngestConsumerHandle => {
	const transport = createSqsTransport({ region: config.region });
	const store = createRawWebhookStore({
		bucket: config.bucket,
		region: config.region,
	});
	return createIngestConsumer({
		transport,
		queueUrl: config.queueUrl,
		concurrency: config.concurrency,
		processMessage: createIngestProcessor({ store }),
	});
};
