/**
 * BORD-1091 (ADR Q §3.3): SQS doorbell receiver for WORKER_DISPATCH=sqs.
 *
 * One long-poll loop per doorbell lane queue (`DOORBELL_LANES`, URLs from
 * OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE). A doorbell only says "a job of this lane
 * was committed": `outbox_jobs` stays the truth and the woken loop claims by
 * lane through the existing fenced-lease pickers. So every received message is
 * deleted right after the wake (valid or not), a lost or duplicate doorbell is
 * harmless (the next-due sweep covers the first, an empty claim the second),
 * and nothing here touches the database.
 *
 * - receive: WaitTimeSeconds 20, up to 10 messages, visibility 30 s;
 * - each valid doorbell (schema + lane equal to the queue's lane) wakes one
 *   parked loop; one message may stand for several jobs (the publisher merges
 *   concurrent rings per lane), and the woken loop's claims chain-wake more;
 * - a successful receive (empty included) is a health tick; receive errors
 *   back off 1 s -> 30 s jittered and do not tick;
 * - stop() aborts the in-flight long polls (AbortController).
 * Logs carry lanes, counts and SQS message ids only, never a body.
 */

import type { Logger } from "@repo/observability";
import {
	DOORBELL_LANES,
	type DoorbellLane,
	parseDoorbellMessage,
	parseSqsQueueUrl,
	resolveDoorbellQueueUrl,
} from "@repo/queue";
import type { SqsTransport } from "@repo/queue/sqs";

/** The slice of the @repo/queue SQS transport the receiver uses. */
export type DoorbellTransport = Pick<SqsTransport, "receive" | "deleteBatch">;

/** Builds the transport for the queues' region (tests inject a fake). */
export type CreateDoorbellTransport = (input: {
	readonly region: string;
}) => DoorbellTransport | Promise<DoorbellTransport>;

export const DOORBELL_WAIT_SECONDS = 20;
export const DOORBELL_MAX_MESSAGES = 10;
export const DOORBELL_VISIBILITY_SECONDS = 30;
const RECEIVE_BACKOFF_BASE_MS = 1_000;
const RECEIVE_BACKOFF_MAX_MS = 30_000;

/**
 * Default: the @repo/queue SQS transport on the SDK default credential chain
 * (the ECS task role). Imported lazily so poll mode never loads the AWS SDK.
 */
export const createDefaultDoorbellTransport: CreateDoorbellTransport = async ({
	region,
}) => {
	const { createSqsTransport } = await import("@repo/queue/sqs");
	return createSqsTransport({ region });
};

export const receiveBackoffMs = (
	consecutiveErrors: number,
	random: () => number = Math.random,
): number => {
	const base = Math.min(
		RECEIVE_BACKOFF_BASE_MS * 2 ** Math.max(consecutiveErrors - 1, 0),
		RECEIVE_BACKOFF_MAX_MS,
	);
	// ±20% so the four lane loops do not retry in lockstep; never above the cap.
	return Math.min(
		RECEIVE_BACKOFF_MAX_MS,
		Math.round(base * (0.8 + random() * 0.4)),
	);
};

export type DoorbellDispatcherOptions = {
	readonly template: string;
	readonly wake: (lane: DoorbellLane, count?: number) => void;
	/** True when the job runs in this worker right now (counted; still woken). */
	readonly isRunning?: (jobId: string) => boolean;
	readonly createTransport?: CreateDoorbellTransport;
	readonly onTick?: () => void;
	readonly logger: Logger;
	readonly lanes?: readonly DoorbellLane[];
	readonly random?: () => number;
};

export type DoorbellDispatcher = {
	/** Aborts the long polls; resolves when every lane loop has exited. */
	readonly stop: () => Promise<void>;
};

const errorSummary = (error: unknown) =>
	error instanceof Error
		? { errorName: error.name, errorMessage: error.message }
		: { errorName: "unknown", errorMessage: "unknown error" };

export const startDoorbellDispatcher = (
	options: DoorbellDispatcherOptions,
): DoorbellDispatcher => {
	const lanes = options.lanes ?? DOORBELL_LANES;
	const urls = new Map(
		lanes.map((lane) => [
			lane,
			resolveDoorbellQueueUrl(options.template, lane),
		]),
	);
	// The template gives every lane the same region (resolveDoorbellQueueUrl).
	const region = parseSqsQueueUrl(
		resolveDoorbellQueueUrl(options.template, lanes[0] ?? "realtime"),
	).region;
	const controller = new AbortController();
	const { signal } = controller;
	const logger = options.logger;
	const random = options.random ?? Math.random;
	let transport: Promise<DoorbellTransport> | null = null;
	const transportFor = () => {
		if (!transport) {
			const created = Promise.resolve().then(() =>
				(options.createTransport ?? createDefaultDoorbellTransport)({
					region,
				}),
			);
			transport = created;
			// A failed setup (e.g. the SDK import) is retried on the next round.
			created.catch(() => {
				if (transport === created) transport = null;
			});
		}
		return transport;
	};

	const sleep = (ms: number) =>
		new Promise<void>((resolve) => {
			if (signal.aborted) {
				resolve();
				return;
			}
			const done = () => {
				clearTimeout(timer);
				signal.removeEventListener("abort", done);
				resolve();
			};
			const timer = setTimeout(done, ms);
			signal.addEventListener("abort", done);
		});

	const handleBatch = async (
		lane: DoorbellLane,
		url: string,
		client: DoorbellTransport,
		messages: Awaited<ReturnType<DoorbellTransport["receive"]>>,
	) => {
		const jobIds = new Set<string>();
		const invalid: string[] = [];
		let running = 0;
		for (const message of messages) {
			const doorbell = parseDoorbellMessage(message.body);
			if (!doorbell || doorbell.lane !== lane) {
				invalid.push(message.messageId);
				continue;
			}
			if (jobIds.has(doorbell.jobId)) continue;
			jobIds.add(doorbell.jobId);
			// Still wake when the job already runs here: the Q1 publisher merges
			// concurrent rings per lane, so the id is only the group's head
			// (review pr-1649 B1). The count is for the log line.
			if (options.isRunning?.(doorbell.jobId)) running += 1;
			options.wake(lane, 1);
		}
		if (jobIds.size > 0) {
			logger.info("Outbox doorbells received", {
				event: "outbox.doorbell.received",
				lane,
				count: jobIds.size,
				...(running > 0 ? { alreadyRunning: running } : {}),
			});
		}
		if (invalid.length > 0) {
			logger.warn("Outbox doorbell messages invalid; deleted", {
				event: "outbox.doorbell.invalid",
				lane,
				count: invalid.length,
				messageIds: invalid,
			});
		}
		try {
			const { failed } = await client.deleteBatch(
				url,
				messages.map((message) => message.receiptHandle),
				{ signal },
			);
			if (failed.length > 0) {
				logger.warn("Outbox doorbell delete partially failed", {
					event: "outbox.doorbell.receive_failed",
					op: "delete",
					lane,
					failed: failed.length,
				});
			}
		} catch (error) {
			if (signal.aborted) return;
			// The messages come back after the visibility timeout and only
			// cost one more (possibly empty) claim.
			logger.warn("Outbox doorbell delete failed", {
				event: "outbox.doorbell.receive_failed",
				op: "delete",
				lane,
				...errorSummary(error),
			});
		}
	};

	const runLane = async (lane: DoorbellLane, url: string) => {
		let consecutiveErrors = 0;
		while (!signal.aborted) {
			let client: DoorbellTransport;
			let messages: Awaited<ReturnType<DoorbellTransport["receive"]>>;
			try {
				client = await transportFor();
				messages = await client.receive(url, {
					waitSeconds: DOORBELL_WAIT_SECONDS,
					max: DOORBELL_MAX_MESSAGES,
					visibilityTimeout: DOORBELL_VISIBILITY_SECONDS,
					signal,
				});
			} catch (error) {
				if (signal.aborted) break;
				consecutiveErrors += 1;
				const backoffMs = receiveBackoffMs(consecutiveErrors, random);
				// No health tick: a worker that can reach neither SQS nor the
				// database turns /healthz stale.
				logger.warn("Outbox doorbell receive failed", {
					event: "outbox.doorbell.receive_failed",
					op: "receive",
					lane,
					consecutiveErrors,
					backoffMs,
					...errorSummary(error),
				});
				await sleep(backoffMs);
				continue;
			}
			consecutiveErrors = 0;
			if (signal.aborted) break;
			options.onTick?.();
			if (messages.length > 0) {
				await handleBatch(lane, url, client, messages);
			}
		}
	};

	const loops = Promise.all(
		[...urls].map(([lane, url]) =>
			runLane(lane, url).catch((error) => {
				logger.error("Outbox doorbell loop crashed", {
					event: "outbox.doorbell.receive_failed",
					op: "loop",
					lane,
					...errorSummary(error),
				});
			}),
		),
	).then(() => undefined);

	logger.info("Outbox doorbell receiver started", {
		lanes: [...urls.keys()],
		region,
		waitSeconds: DOORBELL_WAIT_SECONDS,
		maxMessages: DOORBELL_MAX_MESSAGES,
		visibilityTimeoutSeconds: DOORBELL_VISIBILITY_SECONDS,
	});

	return {
		stop: () => {
			controller.abort();
			return loops;
		},
	};
};
