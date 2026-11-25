import type { Logger } from "@repo/observability";
import type { DoorbellLane } from "@repo/queue";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
	createFakeDoorbellQueues,
	DOORBELL_TEMPLATE,
	doorbellQueueUrl,
	FAKE_TIMERS,
	runUntil,
	runUntilSettled,
} from "./__tests__/fake-doorbell-queues";
import { receiveBackoffMs, startDoorbellDispatcher } from "./sqs-dispatch";

/**
 * BORD-1091 (ADR Q §3.3): the SQS doorbell receiver. A doorbell is only a
 * wake-up: valid ones wake one parked loop of their lane, every message is
 * deleted, and nothing here touches the database.
 */

const START = Date.parse("2026-11-18T10:00:00.000Z");
const WORKSPACE_ID = "6f0c3a52-8d1e-4b7a-9c2f-1e5d7a9b3c40";
const JOB_A = "0f8b9c2e-3d4a-4b5c-8d6e-7f8091a2b3c4";
const JOB_B = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";

const recordingLogger = () => {
	const lines: Array<{
		readonly level: string;
		readonly message: string;
		readonly payload?: Record<string, unknown>;
	}> = [];
	const record =
		(level: string) => (message: string, payload?: Record<string, unknown>) => {
			lines.push({ level, message, payload });
		};
	const logger: Logger = {
		debug: record("debug"),
		info: record("info"),
		warn: record("warn"),
		error: record("error"),
	};
	const events = (event: string) =>
		lines.filter((line) => line.payload?.event === event);
	return { logger, lines, events };
};

const doorbell = (jobId: string, lane: DoorbellLane) => ({
	id: jobId,
	jobType: "message.dispatch",
	workspaceId: WORKSPACE_ID,
	createdAt: new Date(START).toISOString(),
	lane,
});

const setup = (
	overrides: {
		readonly isRunning?: (jobId: string) => boolean;
		readonly createTransport?: () => never;
		readonly random?: () => number;
	} = {},
) => {
	const sqs = createFakeDoorbellQueues();
	const wakes: Array<{ readonly lane: DoorbellLane; readonly at: number }> = [];
	const ticks: number[] = [];
	const regions: string[] = [];
	const { logger, lines, events } = recordingLogger();
	const dispatcher = startDoorbellDispatcher({
		template: DOORBELL_TEMPLATE,
		wake: (lane, count = 1) => {
			for (let i = 0; i < count; i++) wakes.push({ lane, at: Date.now() });
		},
		isRunning: overrides.isRunning,
		createTransport:
			overrides.createTransport ??
			(({ region }) => {
				regions.push(region);
				return sqs.transport;
			}),
		onTick: () => ticks.push(Date.now() - START),
		logger,
		random: overrides.random ?? (() => 0.5),
	});
	return { sqs, dispatcher, wakes, ticks, regions, lines, events };
};

beforeEach(() => {
	vi.useFakeTimers({ toFake: [...FAKE_TIMERS], now: START });
});

afterEach(() => {
	vi.useRealTimers();
});

describe("SQS doorbell receiver", () => {
	test("one long poll per lane queue: wait 20 s, up to 10 messages, visibility 30 s, region from the URL", async () => {
		const { sqs, dispatcher, regions } = setup();
		await runUntil(START + 1);
		expect(regions).toEqual(["eu-south-1"]);
		expect(sqs.receiveCalls.map((call) => call.url).sort()).toEqual(
			["ai", "bulk", "realtime", "status"].map((lane) =>
				doorbellQueueUrl(lane as DoorbellLane),
			),
		);
		for (const call of sqs.receiveCalls) {
			expect(call).toMatchObject({
				waitSeconds: 20,
				max: 10,
				visibilityTimeout: 30,
			});
			expect(call.signal).toBeInstanceOf(AbortSignal);
		}
		await runUntilSettled(dispatcher.stop());
	});

	test("a valid doorbell wakes one loop of its lane and is deleted; duplicates in a batch wake once", async () => {
		const { sqs, dispatcher, wakes, events } = setup();
		await runUntil(START + 1_000);
		sqs.ring(doorbell(JOB_A, "realtime"));
		sqs.ring(doorbell(JOB_A, "realtime"));
		sqs.ring(doorbell(JOB_B, "realtime"));
		await runUntil(START + 2_000);
		expect(wakes.map((wake) => wake.lane)).toEqual(["realtime", "realtime"]);
		expect(sqs.stats.deleted).toBe(3);
		expect(events("outbox.doorbell.received").map((l) => l.payload)).toEqual([
			{ event: "outbox.doorbell.received", lane: "realtime", count: 2 },
		]);
		await runUntilSettled(dispatcher.stop());
	});

	test("invalid bodies and lane mismatches are logged once per batch (ids, no body) and deleted without a wake", async () => {
		const { sqs, dispatcher, wakes, events, lines } = setup();
		await runUntil(START + 1_000);
		const sentinel = "BODY-SENTINEL-9d2f";
		sqs.sendRaw("bulk", `{"jobId":"${sentinel}"`);
		sqs.sendRaw("bulk", JSON.stringify({ hello: sentinel }));
		// A realtime doorbell on the bulk queue: its loop might not claim it.
		sqs.sendRaw(
			"bulk",
			JSON.stringify({
				jobId: JOB_A,
				kind: "message.dispatch",
				lane: "realtime",
				workspaceId: WORKSPACE_ID,
				enqueuedAt: new Date(START).toISOString(),
			}),
		);
		await runUntil(START + 2_000);
		expect(wakes).toEqual([]);
		expect(sqs.stats.deleted).toBe(3);
		const invalid = events("outbox.doorbell.invalid");
		expect(invalid.length).toBeGreaterThanOrEqual(1);
		expect(
			invalid.reduce((sum, line) => sum + Number(line.payload?.count), 0),
		).toBe(3);
		expect(invalid[0]?.payload).toMatchObject({ lane: "bulk" });
		expect(JSON.stringify(lines)).not.toContain(sentinel);
		await runUntilSettled(dispatcher.stop());
	});

	test("review B1: a doorbell whose job already runs here still wakes a loop (a merged group's head) and is counted", async () => {
		const { sqs, dispatcher, wakes, events } = setup({
			isRunning: (jobId) => jobId === JOB_A,
		});
		await runUntil(START + 1_000);
		sqs.ring(doorbell(JOB_A, "status"));
		sqs.ring(doorbell(JOB_B, "status"));
		await runUntil(START + 2_000);
		expect(wakes.map((wake) => wake.lane)).toEqual(["status", "status"]);
		expect(sqs.stats.deleted).toBe(2);
		expect(
			events("outbox.doorbell.received").reduce(
				(sum, line) => sum + Number(line.payload?.alreadyRunning ?? 0),
				0,
			),
		).toBe(1);
		await runUntilSettled(dispatcher.stop());
	});

	test("every successful receive ticks health, empty ones included (<= 20 s apart while idle)", async () => {
		const { dispatcher, ticks } = setup();
		await runUntil(START + 120_000);
		// 4 lanes x one empty long poll every 20 s.
		expect(ticks.length).toBe(4 * 6);
		const gaps = ticks.slice(1).map((at, i) => at - (ticks[i] ?? 0));
		expect(Math.max(...gaps)).toBeLessThanOrEqual(20_000);
		await runUntilSettled(dispatcher.stop());
	});

	test("receive errors back off 1 s -> 30 s jittered without a health tick, then recover", async () => {
		const { sqs, dispatcher, ticks, events } = setup();
		sqs.failReceivesWith(
			Object.assign(new Error("getaddrinfo ENOTFOUND"), { name: "Error" }),
		);
		await runUntil(START + 120_000);
		expect(ticks).toEqual([]);
		const failures = events("outbox.doorbell.receive_failed").filter(
			(line) => line.payload?.lane === "realtime",
		);
		expect(failures.map((line) => line.payload?.backoffMs)).toEqual([
			1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000,
		]);
		expect(failures[0]?.payload).toMatchObject({
			op: "receive",
			errorMessage: "getaddrinfo ENOTFOUND",
		});
		sqs.failReceivesWith(null);
		await runUntil(START + 160_000);
		expect(ticks.length).toBeGreaterThan(0);
		await runUntilSettled(dispatcher.stop());
	});

	test("the backoff is jittered by ±20% and capped at 30 s", () => {
		expect(receiveBackoffMs(1, () => 0)).toBe(800);
		expect(receiveBackoffMs(1, () => 1)).toBe(1_200);
		expect(receiveBackoffMs(3, () => 0.5)).toBe(4_000);
		expect(receiveBackoffMs(20, () => 1)).toBe(30_000);
		expect(receiveBackoffMs(20, () => 0)).toBe(24_000);
	});

	test("a failing transport setup is retried with backoff", async () => {
		let calls = 0;
		const sqs = createFakeDoorbellQueues();
		const { logger } = recordingLogger();
		const dispatcher = startDoorbellDispatcher({
			template: DOORBELL_TEMPLATE,
			wake: () => undefined,
			createTransport: () => {
				calls += 1;
				if (calls === 1)
					throw new Error("Cannot find module '@aws-sdk/client-sqs'");
				return sqs.transport;
			},
			logger,
			random: () => 0.5,
		});
		await runUntil(START + 5_000);
		expect(calls).toBe(2);
		expect(sqs.receiveCalls.length).toBe(4);
		await runUntilSettled(dispatcher.stop());
	});

	test("stop() aborts the in-flight long polls and no receive starts afterwards", async () => {
		const { sqs, dispatcher } = setup();
		await runUntil(START + 5_000);
		expect(sqs.inFlightReceives()).toBe(4);
		const signals = sqs.receiveCalls.map((call) => call.signal);
		const receivesBefore = sqs.stats.receives;
		const stopped = dispatcher.stop();
		expect(signals.every((signal) => signal?.aborted)).toBe(true);
		await runUntilSettled(stopped);
		expect(sqs.inFlightReceives()).toBe(0);
		await runUntil(START + 120_000);
		expect(sqs.stats.receives).toBe(receivesBefore);
	});

	test("a bad template fails at construction", () => {
		const { logger } = recordingLogger();
		expect(() =>
			startDoorbellDispatcher({
				template: "https://sqs.eu-south-1.amazonaws.com/123/no-lane",
				wake: () => undefined,
				logger,
			}),
		).toThrow(/OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE/);
	});
});
