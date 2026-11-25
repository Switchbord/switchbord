/**
 * BORD-1110 (ADR Q §3.5): index.ts entry point of the ingest consumer.
 *
 * `withIngestConsumer(workerHandle, …)` reads the ingest config. With
 * WORKER_INGEST=off (the default) it returns the handle unchanged and imports
 * nothing else: no consumer module, no `@repo/queue`, no AWS SDK, no client.
 * With `sqs` it starts the consumer and returns the worker handle with the
 * consumer joined in: `shutdown(graceMs)` drains the dispatch loops and the
 * in-flight ingests in parallel within the same grace period, `inFlightCount`
 * counts both (health), `stop` stops both. A bad setting throws, so the task
 * fails at boot.
 */
import type { DrainResult } from "../shutdown";
import { type IngestEnv, parseIngestConfig } from "./config";
import type { IngestConsumerHandle } from "./consumer";

export type DrainableHandle = {
	readonly shutdown: (graceMs: number) => Promise<DrainResult>;
	readonly inFlightCount: () => number;
	readonly stop?: () => void;
};

export type IngestStartOptions = {
	readonly env?: IngestEnv;
	readonly logger: {
		info: (message: string, fields?: Record<string, unknown>) => void;
	};
};

/** The worker handle with the consumer's stop/drain/in-flight count joined in. */
export const joinIngestConsumer = <H extends DrainableHandle>(
	handle: H,
	consumer: IngestConsumerHandle,
): H => ({
	...handle,
	stop: () => {
		consumer.stop();
		handle.stop?.();
	},
	inFlightCount: () => handle.inFlightCount() + consumer.inFlightCount(),
	shutdown: async (graceMs: number): Promise<DrainResult> => {
		const [worker, ingest] = await Promise.all([
			handle.shutdown(graceMs),
			consumer.shutdown(graceMs),
		]);
		return {
			drained: worker.drained && ingest.drained,
			inFlight:
				worker.inFlight < 0 || ingest.inFlight < 0
					? -1
					: worker.inFlight + ingest.inFlight,
		};
	},
});

export const withIngestConsumer = async <H extends DrainableHandle>(
	handle: H,
	options: IngestStartOptions,
): Promise<H> => {
	const config = await parseIngestConfig(options.env ?? process.env);
	if (config.mode === "off") return handle;
	const { startIngestConsumer } = await import("./consumer");
	const consumer = startIngestConsumer(config);
	options.logger.info("Ingest consumer started", {
		concurrency: config.concurrency,
		region: config.region,
	});
	return joinIngestConsumer(handle, consumer);
};
