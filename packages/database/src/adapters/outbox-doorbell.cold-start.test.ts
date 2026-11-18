// BORD-1091: a cold function's first ring cannot block the request beyond
// OUTBOX_DOORBELL_TIMEOUT_MS, even while the SDK transport module (the lazy
// `@repo/queue/sqs` chunk) is still loading or the transport never answers. A
// late load finishes in the background and the next ring uses it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ringOutboxDoorbell } from "./outbox-doorbell";

const sqs = vi.hoisted(() => ({ sends: 0, loadedAt: 0 }));
const SLOW_LOAD_MS = 400;

vi.mock("@repo/queue/sqs", async () => {
	// A cold Vercel function: loading the SDK chunk takes a while.
	await new Promise((resolve) => setTimeout(resolve, SLOW_LOAD_MS));
	sqs.loadedAt = Date.now();
	return {
		createSqsTransport: ({ region }: { region: string }) => ({
			region,
			send: async () => {
				sqs.sends += 1;
				return { messageId: "m" };
			},
		}),
		resolveQueueCredentials: () => undefined,
	};
});

const failureLines = () =>
	vi
		.mocked(console.log)
		.mock.calls.map((call) => String(call[0]))
		.filter((line) => line.includes('"outbox.doorbell.failed"'))
		.map((line) => JSON.parse(line) as Record<string, unknown>);

describe("cold start", () => {
	beforeEach(() => {
		vi.stubEnv("OUTBOX_DOORBELL", "sqs");
		vi.stubEnv(
			"OUTBOX_DOORBELL_QUEUE_URL_TEMPLATE",
			"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-{lane}",
		);
		vi.stubEnv("OUTBOX_DOORBELL_TIMEOUT_MS", "100");
		vi.spyOn(console, "log").mockImplementation(() => undefined);
	});
	afterEach(() => {
		vi.unstubAllEnvs();
		vi.restoreAllMocks();
	});

	it("the first ring returns at the deadline while the SDK still loads; the next ring sends", async () => {
		const started = Date.now();
		await expect(
			ringOutboxDoorbell({
				id: "6f9c2a52-4d1e-4c55-9a3e-0b7d2f1e8c41",
				jobType: "message.dispatch",
				workspaceId: "0b7d2f1e-4d1e-4c55-9a3e-6f9c2a528c41",
			}),
		).resolves.toBeUndefined();
		const waited = Date.now() - started;
		expect(waited).toBeLessThan(SLOW_LOAD_MS - 100); // bounded by the 100 ms deadline, not the load
		expect(sqs.sends).toBe(0);
		expect(failureLines()).toEqual([
			expect.objectContaining({
				event: "outbox.doorbell.failed",
				reason: "timeout",
				errorName: "TimeoutError",
			}),
		]);

		await vi.waitFor(() => expect(sqs.loadedAt).toBeGreaterThan(0), {
			timeout: 3000,
		});
		await ringOutboxDoorbell({
			id: "7a9c2a52-4d1e-4c55-9a3e-0b7d2f1e8c42",
			jobType: "message.dispatch",
			workspaceId: "0b7d2f1e-4d1e-4c55-9a3e-6f9c2a528c41",
		});
		expect(sqs.sends).toBe(1);
		expect(failureLines()).toHaveLength(1);
	});
});
