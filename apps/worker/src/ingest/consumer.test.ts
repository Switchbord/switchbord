/**
 * BORD-1110 (ADR Q §3.5): the ingest loop — bounded concurrency, delete only on
 * the processor's say-so, receive backoff, and the shutdown drain (k).
 */
import { describe, expect, it, vi } from "vitest";
import {
	createIngestConsumer,
	RECEIVE_BACKOFF_MAX_MS,
	receiveBackoffMs,
} from "./consumer";
import type { IngestLogRecord } from "./log";
import type { IngestResult } from "./processor";
import { createFakeSqs } from "./test-support";

const QUEUE_URL =
	"https://sqs.eu-south-1.amazonaws.com/000000000000/sb12-ingest";
const RECORDED: IngestResult = { outcome: "recorded", delete: true };
const KEPT: IngestResult = { outcome: "transient_error", delete: false };

/** A processor whose calls stay open until released. */
const gatedProcessor = () => {
	const open: Array<(result: IngestResult) => void> = [];
	let active = 0;
	let maxActive = 0;
	const processMessage = vi.fn(
		() =>
			new Promise<IngestResult>((resolve) => {
				active += 1;
				maxActive = Math.max(maxActive, active);
				open.push((result) => {
					active -= 1;
					resolve(result);
				});
			}),
	);
	return {
		processMessage,
		releaseAll: (result: IngestResult = RECORDED) => {
			for (const release of open.splice(0)) release(result);
		},
		releaseOne: (result: IngestResult = RECORDED) => open.shift()?.(result),
		maxActive: () => maxActive,
	};
};

const silent = () => {};

describe("ingest consumer loop (BORD-1110)", () => {
	it("(k) shutdown aborts the long poll, stops receiving, drains in-flight messages and still deletes them", async () => {
		const sqs = createFakeSqs();
		const gate = gatedProcessor();
		const consumer = createIngestConsumer({
			transport: sqs.transport,
			queueUrl: QUEUE_URL,
			concurrency: 4,
			processMessage: gate.processMessage,
			log: silent,
		});
		const handles = [sqs.send("m1"), sqs.send("m2")];
		await vi.waitFor(() =>
			expect(gate.processMessage).toHaveBeenCalledTimes(2),
		);
		// Two slots left: the loop is back in a long poll for at most 2 messages.
		await vi.waitFor(() => expect(sqs.pendingPolls()).toBe(1));
		expect(sqs.receives.at(-1)).toEqual({ max: 2, waitSeconds: 20 });

		const shutdown = consumer.shutdown(5000);
		await vi.waitFor(() => expect(sqs.abortedPolls()).toBe(1));
		expect(consumer.inFlightCount()).toBe(2);
		const receivesAtStop = sqs.receives.length;

		gate.releaseAll();
		await expect(shutdown).resolves.toEqual({ drained: true, inFlight: 0 });
		expect([...sqs.deleted].sort()).toEqual([...handles].sort());

		sqs.send("m3");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(sqs.receives.length).toBe(receivesAtStop);
		expect(gate.processMessage).toHaveBeenCalledTimes(2);
	});

	it("(k) when the grace period elapses, unfinished messages are left undeleted", async () => {
		const sqs = createFakeSqs();
		const gate = gatedProcessor();
		const consumer = createIngestConsumer({
			transport: sqs.transport,
			queueUrl: QUEUE_URL,
			concurrency: 2,
			processMessage: gate.processMessage,
			log: silent,
		});
		sqs.send("slow");
		await vi.waitFor(() => expect(gate.processMessage).toHaveBeenCalled());
		await expect(consumer.shutdown(30)).resolves.toEqual({
			drained: false,
			inFlight: 1,
		});
		expect(sqs.deleted).toEqual([]);
		gate.releaseAll(KEPT);
	});

	it("deletes only messages whose outcome says delete", async () => {
		const sqs = createFakeSqs();
		const results = new Map<string, IngestResult>([
			["recorded", RECORDED],
			["kept", KEPT],
			["mismatch", { outcome: "signature_mismatch", delete: true }],
			["missing", { outcome: "missing_object", delete: false }],
		]);
		const consumer = createIngestConsumer({
			transport: sqs.transport,
			queueUrl: QUEUE_URL,
			concurrency: 4,
			processMessage: async (message) => results.get(message.body) ?? KEPT,
			log: silent,
		});
		const handles = new Map(
			[...results.keys()].map((body) => [body, sqs.send(body)]),
		);
		await vi.waitFor(() => expect(sqs.deleted).toHaveLength(2));
		await consumer.shutdown(1000);
		expect([...sqs.deleted].sort()).toEqual(
			[handles.get("recorded"), handles.get("mismatch")].sort(),
		);
	});

	it("never runs more than `concurrency` messages and asks only for free slots (≤ 10)", async () => {
		const sqs = createFakeSqs();
		const gate = gatedProcessor();
		const consumer = createIngestConsumer({
			transport: sqs.transport,
			queueUrl: QUEUE_URL,
			concurrency: 3,
			processMessage: gate.processMessage,
			log: silent,
		});
		for (let index = 0; index < 7; index += 1) sqs.send(`m${index}`);
		await vi.waitFor(() =>
			expect(gate.processMessage).toHaveBeenCalledTimes(3),
		);
		for (let released = 0; released < 7; released += 1) {
			await vi.waitFor(() =>
				expect(consumer.inFlightCount()).toBeGreaterThan(0),
			);
			gate.releaseOne();
			await new Promise((resolve) => setTimeout(resolve, 5));
		}
		await vi.waitFor(() => expect(sqs.deleted).toHaveLength(7));
		await consumer.shutdown(1000);
		expect(gate.maxActive()).toBe(3);
		expect(sqs.receives.every((receive) => receive.max <= 3)).toBe(true);
		expect(sqs.receives[0]).toEqual({ max: 3, waitSeconds: 20 });

		const wide = createFakeSqs();
		const wideConsumer = createIngestConsumer({
			transport: wide.transport,
			queueUrl: QUEUE_URL,
			concurrency: 16,
			processMessage: async () => RECORDED,
			log: silent,
		});
		await vi.waitFor(() => expect(wide.pendingPolls()).toBe(1));
		expect(wide.receives[0]).toEqual({ max: 10, waitSeconds: 20 });
		await wideConsumer.shutdown(1000);
	});

	it("backs off 1 s → 30 s with jitter on receive errors, then recovers; the shutdown abort is not a failure", async () => {
		const sqs = createFakeSqs();
		for (let index = 0; index < 7; index += 1) {
			sqs.receiveFailures.push(
				Object.assign(new Error("connect ETIMEDOUT"), { name: "TimeoutError" }),
			);
		}
		const delays: number[] = [];
		const logged: IngestLogRecord[] = [];
		const consumer = createIngestConsumer({
			transport: sqs.transport,
			queueUrl: QUEUE_URL,
			concurrency: 2,
			processMessage: async () => RECORDED,
			log: (_level, record) => logged.push(record),
			sleep: async (ms) => {
				delays.push(ms);
			},
			random: () => 1,
		});
		const handle = sqs.send("after-outage");
		await vi.waitFor(() => expect(sqs.deleted).toEqual([handle]));
		expect(delays).toEqual([1500, 3000, 6000, 12_000, 24_000, 30_000, 30_000]);
		expect(logged.filter((record) => record.stage === "receive")).toHaveLength(
			7,
		);
		await consumer.shutdown(1000);
		expect(logged.filter((record) => record.stage === "receive")).toHaveLength(
			7,
		);
		expect(logged.every((record) => record.event === "ingest.failed")).toBe(
			true,
		);
	});

	it("receiveBackoffMs stays within [base, 1.5 × base] and never above 30 s", () => {
		expect(receiveBackoffMs(1, () => 0)).toBe(1000);
		expect(receiveBackoffMs(1, () => 1)).toBe(1500);
		expect(receiveBackoffMs(3, () => 0.5)).toBe(5000);
		expect(receiveBackoffMs(20, () => 1)).toBe(RECEIVE_BACKOFF_MAX_MS);
		expect(receiveBackoffMs(6, () => 0)).toBe(RECEIVE_BACKOFF_MAX_MS);
	});

	it("a failed delete is logged and the loop keeps going", async () => {
		const sqs = createFakeSqs();
		sqs.transport.deleteBatch.mockRejectedValueOnce(
			Object.assign(new Error("Service Unavailable"), {
				name: "InternalError",
			}),
		);
		const logged: IngestLogRecord[] = [];
		const consumer = createIngestConsumer({
			transport: sqs.transport,
			queueUrl: QUEUE_URL,
			concurrency: 1,
			processMessage: async () => RECORDED,
			log: (_level, record) => logged.push(record),
		});
		sqs.send("first");
		const second = sqs.send("second");
		await vi.waitFor(() => expect(sqs.deleted).toEqual([second]));
		await consumer.shutdown(1000);
		expect(logged).toEqual([
			expect.objectContaining({
				event: "ingest.failed",
				stage: "delete",
				outcome: "recorded",
				error: "InternalError",
			}),
		]);
	});
});
