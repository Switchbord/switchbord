import { listOutboxJobs } from "@repo/database";
import { JobQueue } from "@repo/domain";
import { describe, expect, test } from "vitest";
import { runWorkerCycle } from "./worker";

describe("worker cycle", () => {
	test("processes queued jobs", async () => {
		const queue = new JobQueue();
		queue.enqueue({ task: "demo" });
		await runWorkerCycle(queue);
		expect(queue.stats().processed).toBe(1);
	});

	test("processes the next outbox job when no in-memory queue is provided", async () => {
		const before = await listOutboxJobs();
		const pendingBefore = before.find((job) => job.status === "pending");

		expect(pendingBefore).toBeDefined();

		await runWorkerCycle();

		const after = await listOutboxJobs();
		const processed = after.find((job) => job.id === pendingBefore?.id);

		expect(processed?.status).toBe("completed");
	});
});
