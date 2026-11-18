/**
 * BORD-1110 (ADR Q §3.5, §5): WORKER_INGEST config and the index.ts wiring.
 * (j) Off (the default) starts no consumer and loads no ingest/AWS module.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
	IngestConfigError,
	isS3BucketName,
	parseIngestConfig,
	parseIngestMode,
} from "./config";
import type { IngestConsumerHandle } from "./consumer";

const loaded = vi.hoisted(() => ({
	consumer: 0,
	queue: 0,
	sqs: 0,
	rawStore: 0,
}));
const fakeConsumer = vi.hoisted(() => ({
	stop: vi.fn(),
	shutdown: vi.fn(async (_graceMs: number) => ({ drained: true, inFlight: 0 })),
	inFlightCount: vi.fn(() => 2),
}));

vi.mock("./consumer", () => {
	loaded.consumer += 1;
	return { startIngestConsumer: vi.fn(() => fakeConsumer) };
});
vi.mock("@repo/queue", async (importOriginal) => {
	loaded.queue += 1;
	return await importOriginal<typeof import("@repo/queue")>();
});
vi.mock("@repo/queue/sqs", () => {
	loaded.sqs += 1;
	return {};
});
vi.mock("@repo/queue/raw-store", () => {
	loaded.rawStore += 1;
	return {};
});

const { joinIngestConsumer, withIngestConsumer } = await import("./start");

const QUEUE_URL =
	"https://sqs.eu-south-1.amazonaws.com/311011099108/sb12-ingest";
const BUCKET = "sb12-webhook-raw-311011099108-eu-south-1";
const SQS_ENV = {
	WORKER_INGEST: "sqs",
	INGEST_QUEUE_URL: QUEUE_URL,
	INGEST_RAW_BUCKET: BUCKET,
};

const workerHandle = () => ({
	stop: vi.fn(),
	shutdown: vi.fn(async (_graceMs: number) => ({ drained: true, inFlight: 0 })),
	inFlightCount: vi.fn(() => 1),
	queue: { marker: "kept" },
});

const logger = { info: vi.fn() };

describe("WORKER_INGEST=off (j)", () => {
	it("is the default and returns the worker handle untouched, with no ingest or AWS module loaded", async () => {
		for (const env of [{}, { WORKER_INGEST: "" }, { WORKER_INGEST: " off " }]) {
			const handle = workerHandle();
			expect(await withIngestConsumer(handle, { env, logger })).toBe(handle);
		}
		expect(loaded).toEqual({ consumer: 0, queue: 0, sqs: 0, rawStore: 0 });
		expect(logger.info).not.toHaveBeenCalled();
	});

	it("index.ts imports the ingest wiring only dynamically, never the queue package or the consumer", () => {
		const index = readFileSync(
			fileURLToPath(new URL("../index.ts", import.meta.url)),
			"utf8",
		);
		expect(index).toContain('await import("./ingest/start")');
		expect(index).not.toMatch(/^import[^;]*from "\.\/ingest\//m);
		expect(index).not.toMatch(/from "@repo\/queue/);
		expect(index).not.toContain("ingest/consumer");
		// The joined handle replaces workerHandle before the shutdown is built.
		expect(index.indexOf("withIngestConsumer(workerHandle")).toBeLessThan(
			index.indexOf("const shutdown = createGracefulShutdown"),
		);
	});
});

describe("ingest config", () => {
	it("rejects every WORKER_INGEST value other than off and sqs, without echoing it", async () => {
		for (const value of ["SQS", "on", "true", "poll", "sqs,off"]) {
			expect(() => parseIngestMode({ WORKER_INGEST: value })).toThrow(
				IngestConfigError,
			);
			await expect(
				withIngestConsumer(workerHandle(), {
					env: { WORKER_INGEST: value },
					logger,
				}),
			).rejects.toThrow("WORKER_INGEST must be off or sqs.");
		}
	});

	it("parses the sqs settings: region from the URL, default concurrency 4", async () => {
		expect(await parseIngestConfig(SQS_ENV)).toEqual({
			mode: "sqs",
			queueUrl: QUEUE_URL,
			region: "eu-south-1",
			bucket: BUCKET,
			concurrency: 4,
		});
		expect(
			await parseIngestConfig({ ...SQS_ENV, WORKER_INGEST_CONCURRENCY: "16" }),
		).toMatchObject({ concurrency: 16 });
		expect(
			await parseIngestConfig({ ...SQS_ENV, WORKER_INGEST_CONCURRENCY: " 1 " }),
		).toMatchObject({ concurrency: 1 });
	});

	it.each([
		[{ INGEST_QUEUE_URL: undefined }, "INGEST_QUEUE_URL is required"],
		[
			{ INGEST_QUEUE_URL: "https://example.com/queue" },
			"INGEST_QUEUE_URL must look like",
		],
		[
			{
				INGEST_QUEUE_URL:
					"https://sqs.eu-south-1.amazonaws.com/311011099108/sb12-doorbell-realtime",
			},
			"must name the sb12-ingest queue",
		],
		[{ INGEST_RAW_BUCKET: " " }, "INGEST_RAW_BUCKET is required"],
		[
			{ INGEST_RAW_BUCKET: "Bad_Bucket" },
			"INGEST_RAW_BUCKET must be an S3 bucket name",
		],
		[
			{ INGEST_RAW_BUCKET: "192.168.0.1" },
			"INGEST_RAW_BUCKET must be an S3 bucket name",
		],
		[{ WORKER_INGEST_CONCURRENCY: "0" }, "WORKER_INGEST_CONCURRENCY must be"],
		[{ WORKER_INGEST_CONCURRENCY: "17" }, "WORKER_INGEST_CONCURRENCY must be"],
		[{ WORKER_INGEST_CONCURRENCY: "2.5" }, "WORKER_INGEST_CONCURRENCY must be"],
		[
			{ WORKER_INGEST_CONCURRENCY: "four" },
			"WORKER_INGEST_CONCURRENCY must be",
		],
	])("fails fast on %j", async (override, message) => {
		const env = { ...SQS_ENV, ...override };
		const error = await parseIngestConfig(env).catch((caught) => caught);
		expect(error).toBeInstanceOf(IngestConfigError);
		expect(String(error.message)).toContain(message);
		for (const value of Object.values(override)) {
			if (value && value.trim().length > 3) {
				expect(String(error.message)).not.toContain(value.trim());
			}
		}
	});

	it("applies the S3 bucket naming rules", () => {
		expect(isS3BucketName(BUCKET)).toBe(true);
		for (const bad of [
			"ab",
			"a..b",
			"a.-b",
			"xn--bucket",
			"bucket-s3alias",
			"-bucket",
			"bucket-",
		]) {
			expect(isS3BucketName(bad)).toBe(false);
		}
	});
});

describe("WORKER_INGEST=sqs wiring", () => {
	it("starts the consumer and joins its stop, drain and in-flight count into the worker handle", async () => {
		const handle = workerHandle();
		const joined = await withIngestConsumer(handle, { env: SQS_ENV, logger });
		expect(loaded.consumer).toBe(1);
		expect(joined).not.toBe(handle);
		expect(joined.queue).toBe(handle.queue);
		expect(joined.inFlightCount()).toBe(3);
		await expect(joined.shutdown(7000)).resolves.toEqual({
			drained: true,
			inFlight: 0,
		});
		expect(handle.shutdown).toHaveBeenCalledWith(7000);
		expect(fakeConsumer.shutdown).toHaveBeenCalledWith(7000);
		joined.stop?.();
		expect(fakeConsumer.stop).toHaveBeenCalled();
		expect(handle.stop).toHaveBeenCalled();
		expect(logger.info).toHaveBeenCalledWith("Ingest consumer started", {
			concurrency: 4,
			region: "eu-south-1",
		});
	});

	it("the joined drain runs both in parallel and reports what is left", async () => {
		const handle = {
			shutdown: vi.fn(
				(_graceMs: number) =>
					new Promise<{ drained: boolean; inFlight: number }>((resolve) =>
						setTimeout(() => resolve({ drained: true, inFlight: 0 }), 20),
					),
			),
			inFlightCount: () => 0,
		};
		const consumer: IngestConsumerHandle = {
			stop: vi.fn(),
			inFlightCount: () => 1,
			shutdown: vi.fn(async (_graceMs: number) => ({
				drained: false,
				inFlight: 1,
			})),
		};
		const joined = joinIngestConsumer(handle, consumer);
		const started = Date.now();
		await expect(joined.shutdown(50)).resolves.toEqual({
			drained: false,
			inFlight: 1,
		});
		expect(consumer.shutdown).toHaveBeenCalledWith(50);
		expect(Date.now() - started).toBeLessThan(1000);
		const unknown = joinIngestConsumer(
			{
				...handle,
				shutdown: async (_graceMs: number) => ({
					drained: false,
					inFlight: -1,
				}),
			},
			consumer,
		);
		await expect(unknown.shutdown(1)).resolves.toEqual({
			drained: false,
			inFlight: -1,
		});
	});
});
