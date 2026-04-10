import { randomUUID } from "node:crypto";
import { JobQueue } from "@repo/domain";
import { describe, expect, test, vi } from "vitest";

const nowIso = () => new Date().toISOString();

const mockOutboxJob = (overrides: Record<string, unknown> = {}) => ({
	id: randomUUID(),
	jobType: "process_webhook_event",
	status: "pending" as const,
	priority: 100,
	scheduledAt: nowIso(),
	attemptCount: 0,
	maxAttempts: 10,
	dedupeKey: undefined,
	payloadSummary: "No payload",
	...overrides,
});

const mockClaimNextOutboxJob = vi.fn();
const mockCompleteOutboxJob = vi.fn();
const mockExecuteOutboxJob = vi.fn();
const mockFailOutboxJob = vi.fn();
const mockListOutboxJobs = vi.fn();

// Mock @repo/database so tests don't need a real Supabase connection
vi.mock("@repo/database", () => ({
	claimNextOutboxJob: mockClaimNextOutboxJob,
	completeOutboxJob: mockCompleteOutboxJob,
	executeOutboxJob: mockExecuteOutboxJob,
	failOutboxJob: mockFailOutboxJob,
	listOutboxJobs: mockListOutboxJobs,
}));

describe("worker cycle", () => {
	test("processes queued jobs", async () => {
		const { runWorkerCycle } = await import("./worker");
		const queue = new JobQueue();
		queue.enqueue({ task: "demo" });
		await runWorkerCycle(queue);
		expect(queue.stats().processed).toBe(1);
	});

	test("processes the next outbox job when no in-memory queue is provided", async () => {
		const pendingJob = mockOutboxJob({ id: "pending-job-1" });
		mockClaimNextOutboxJob.mockResolvedValueOnce({
			...pendingJob,
			status: "running",
			startedAt: nowIso(),
			attemptCount: 1,
		});
		mockExecuteOutboxJob.mockResolvedValueOnce({
			jobType: "process_webhook_event",
			summary: "executed pending-job-1",
		});
		mockCompleteOutboxJob.mockResolvedValueOnce({
			...pendingJob,
			status: "completed",
			finishedAt: nowIso(),
		});

		const { runWorkerCycle } = await import("./worker");
		await runWorkerCycle();

		expect(mockClaimNextOutboxJob).toHaveBeenCalled();
		expect(mockExecuteOutboxJob).toHaveBeenCalled();
		expect(mockCompleteOutboxJob).toHaveBeenCalled();
	});
});
