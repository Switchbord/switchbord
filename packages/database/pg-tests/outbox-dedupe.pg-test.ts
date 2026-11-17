// BORD-1087 (T1): outbox dedupe on (workspace_id, dedupe_key) for the journey
// keys, against the real unique constraint, through PostgREST and the
// production enqueue adapter (upsert ignoreDuplicates → duplicate error).
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { queueOutboxJobInSupabase } from "../src/adapters/messages";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	type SeededWorkspace,
	seedWorkspace,
} from "./harness";

vi.mock("../src/broadcast", () => ({ broadcastEvent: vi.fn() }));

const pool = createPool(20);
const rest = createRestClient("service_role");
const seeded: SeededWorkspace[] = [];

const freshWorkspace = async () => {
	const ws = await seedWorkspace(pool);
	seeded.push(ws);
	return ws;
};

// The duplicate detector the webhook path uses (BORD-1093 #1610,
// isDuplicateOutboxJobError): SQLSTATE 23505 or the historical message.
const DUPLICATE = /duplicate key value violates unique constraint/i;

const jobCount = async (workspaceId: string, dedupeKey: string) =>
	(
		await pool.query<{ n: number }>(
			"select count(*)::int as n from public.outbox_jobs where workspace_id = $1 and dedupe_key = $2",
			[workspaceId, dedupeKey],
		)
	).rows[0].n;

afterAll(async () => {
	for (const ws of seeded) await dropWorkspace(pool, ws.workspaceId);
	await pool.end();
});

describe("outbox dedupe_key (real Postgres + PostgREST)", () => {
	it("the journey contact.created key enqueues once; a retry gets the duplicate error", async () => {
		const ws = await freshWorkspace();
		const dedupeKey = `journey:contact.created:${randomUUID()}:${ws.contactId}`;
		const job = await queueOutboxJobInSupabase(
			rest,
			{ jobType: "journey_trigger", dedupeKey, payload: { synthetic: true } },
			ws.workspaceId,
		);
		expect(job.status).toBe("pending");
		await expect(
			queueOutboxJobInSupabase(
				rest,
				{ jobType: "journey_trigger", dedupeKey, payload: { synthetic: true } },
				ws.workspaceId,
			),
		).rejects.toThrow(DUPLICATE);
		expect(await jobCount(ws.workspaceId, dedupeKey)).toBe(1);
	});

	it("12 concurrent enqueues of one journey.resume key: exactly one job, 11 duplicates", async () => {
		const ws = await freshWorkspace();
		const dedupeKey = `journey.resume:${randomUUID()}`;
		const results = await Promise.allSettled(
			Array.from({ length: 12 }, () =>
				queueOutboxJobInSupabase(
					rest,
					{ jobType: "journey_resume", dedupeKey },
					ws.workspaceId,
				),
			),
		);
		const fulfilled = results.filter((r) => r.status === "fulfilled");
		const rejected = results.flatMap((r) =>
			r.status === "rejected" ? [String(r.reason)] : [],
		);
		expect(fulfilled).toHaveLength(1);
		expect(rejected).toHaveLength(11);
		for (const reason of rejected) expect(reason).toMatch(DUPLICATE);
		expect(await jobCount(ws.workspaceId, dedupeKey)).toBe(1);
	});

	it("the key is scoped per workspace, and a raw INSERT duplicate is SQLSTATE 23505", async () => {
		const a = await freshWorkspace();
		const b = await freshWorkspace();
		const dedupeKey = `journey:contact.created:${randomUUID()}:shared`;
		await queueOutboxJobInSupabase(
			rest,
			{ jobType: "journey_trigger", dedupeKey },
			a.workspaceId,
		);
		await queueOutboxJobInSupabase(
			rest,
			{ jobType: "journey_trigger", dedupeKey },
			b.workspaceId,
		);
		expect(await jobCount(a.workspaceId, dedupeKey)).toBe(1);
		expect(await jobCount(b.workspaceId, dedupeKey)).toBe(1);

		const raw = await rest.from("outbox_jobs").insert({
			workspace_id: a.workspaceId,
			job_type: "journey_trigger",
			dedupe_key: dedupeKey,
		});
		expect(raw.error?.code).toBe("23505");
		expect(raw.error?.message).toMatch(DUPLICATE);

		// NULL keys never collide (no dedupe requested).
		await pool.query(
			"insert into public.outbox_jobs (workspace_id, job_type) values ($1, 'x'), ($1, 'x')",
			[a.workspaceId],
		);
	});
});
