// BORD-1087 (T1) / BORD-1085 (PLT-01, DB-06): negative grant tests through the
// real PostgREST with anon / authenticated JWTs, and the service_role control.
// A regression that re-opens one of these holes fails here, not in production.
import { afterAll, describe, expect, it } from "vitest";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	type SeededWorkspace,
	seedWorkspace,
} from "./harness";

const pool = createPool(5);
const seeded: SeededWorkspace[] = [];

afterAll(async () => {
	for (const ws of seeded) await dropWorkspace(pool, ws.workspaceId);
	await pool.end();
});

const DENIED = /permission denied/i;

const clientRpcs = (workspaceId: string) =>
	[
		["claim_next_outbox_job", { p_workspace_id: workspaceId }],
		["claim_next_realtime_outbox_job", { p_workspace_id: workspaceId }],
		["release_stuck_outbox_jobs", { p_max_age: "0 seconds" }],
		[
			"increment_usage_stat",
			{
				p_workspace_id: workspaceId,
				p_period: "2026-11-01",
				p_metric: "synthetic",
				p_increment: 1,
			},
		],
		[
			"sb_read_workspace_secret",
			{ p_workspace_id: workspaceId, p_secret_kind: "meta-access-token" },
		],
		["sb_resolve_workspace_by_verify_token", { p_verify_token: "synthetic" }],
	] as const;

describe("client roles cannot reach ops RPCs or ops tables (real PostgREST)", () => {
	it("anon and authenticated get permission denied on every ops/secret RPC", async () => {
		const ws = await seedWorkspace(pool);
		seeded.push(ws);
		for (const role of ["anon", "authenticated"] as const) {
			const client = createRestClient(role, { sub: ws.workspaceId });
			for (const [fn, args] of clientRpcs(ws.workspaceId)) {
				const result = await client.rpc(fn as never, args as never);
				expect(result.error?.message, `${role} → ${fn}`).toMatch(DENIED);
			}
		}
	});

	it("anon and authenticated cannot write ops tables; authenticated cannot read the queue", async () => {
		const ws = await seedWorkspace(pool);
		seeded.push(ws);
		for (const role of ["anon", "authenticated"] as const) {
			const client = createRestClient(role, { sub: ws.workspaceId });
			const insert = await client
				.from("outbox_jobs")
				.insert({ workspace_id: ws.workspaceId, job_type: "template.sync" });
			expect(insert.error?.message, `${role} insert outbox_jobs`).toMatch(
				DENIED,
			);
			const webhook = await client.from("webhook_events").select("id").limit(1);
			expect(webhook.error?.message, `${role} read webhook_events`).toMatch(
				DENIED,
			);
		}
		const count = await pool.query<{ n: number }>(
			"select count(*)::int as n from public.outbox_jobs where workspace_id = $1",
			[ws.workspaceId],
		);
		expect(count.rows[0].n).toBe(0);
	});

	it("service_role keeps its paths (control)", async () => {
		const ws = await seedWorkspace(pool);
		seeded.push(ws);
		const admin = createRestClient("service_role");
		const claim = await admin.rpc(
			"claim_next_outbox_job" as never,
			{
				p_workspace_id: ws.workspaceId,
			} as never,
		);
		expect(claim.error).toBeNull();
		const read = await admin.from("outbox_jobs").select("id").limit(1);
		expect(read.error).toBeNull();
	});
});
