import { JobQueue } from "@repo/domain";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

let runWorkerCycle: typeof import("./worker").runWorkerCycle;
let listOutboxJobs: typeof import("@repo/database").listOutboxJobs;

beforeEach(async () => {
	process.env.WHATSAPP_PLATFORM_DATA_MODE = "mock";
	vi.resetModules();
	({ listOutboxJobs } = await import("@repo/database"));
	({ runWorkerCycle } = await import("./worker"));
});

afterEach(() => {
	delete process.env.WHATSAPP_PLATFORM_DATA_MODE;
});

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
