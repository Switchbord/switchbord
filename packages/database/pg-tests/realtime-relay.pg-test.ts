// BORD-1102 (ADR RT §4.4, §9, PR RT-3): the relay wiring against real
// Postgres. Capture on, a real supabase-js service_role client through the
// harness PostgREST, and a fake AppSync publisher that records every frame
// (no AWS: the publisher never signs or sends). Fixtures are random
// workspaces with synthetic text only.
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
	flushWorkspaceChanges,
	realtimeRelayIdle,
	resetRealtimeRelayForTests,
	setRealtimeRelayRuntimeForTests,
} from "../../realtime/src/server/relay";
import { parseRealtimeFrame } from "../../realtime/src/v2/contract";
import {
	type RealtimeRpcClient,
	readRealtimeChangesSince,
	resetRealtimeRelayWiringForTests,
	runRealtimeRelaySweepTick,
	scheduleRealtimeFlushForWorkspace,
} from "../src/realtime-relay";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	type SeededWorkspace,
	seedMessage,
	seedWorkspace,
} from "./harness";

type Db = Pick<pg.Pool, "query">;
type Frame = { readonly channel: string; readonly seqs: readonly number[] };

const pool = createPool(20);
const service = createRestClient(
	"service_role",
) as unknown as RealtimeRpcClient;
const seeded: SeededWorkspace[] = [];
const frames: Frame[] = [];
let previousBackend: string | undefined;

/** Fake AppSync publisher: records every changes frame, in publish order. */
const publisher = {
	publish: async (channel: string, events: readonly string[]) => {
		for (const event of events) {
			const frame = parseRealtimeFrame(event);
			if (!frame) throw new Error("fake AppSync: invalid frame");
			if (frame.kind === "changes") {
				frames.push({ channel, seqs: frame.changes.map((c) => c.seq) });
			}
		}
		return { requests: Math.ceil(events.length / 5), events: events.length };
	},
};

const setCapture = (enabled: boolean) =>
	pool.query(
		"update public.realtime_capture_settings set enabled = $1, updated_at = now() where id",
		[enabled],
	);

const freshWorkspace = async () => {
	await setCapture(false);
	const ws = await seedWorkspace(pool);
	seeded.push(ws);
	await setCapture(true);
	return ws;
};

const lastSeq = async (workspaceId: string) =>
	Number(
		(
			await pool.query<{ last_seq: string }>(
				"select last_seq from public.realtime_workspace_state where workspace_id = $1",
				[workspaceId],
			)
		).rows[0]?.last_seq ?? 0,
	);

const committedSeqs = async (workspaceId: string, after = 0) =>
	(
		await pool.query<{ seq: string }>(
			"select seq from public.realtime_changes where workspace_id = $1 and seq > $2 order by seq",
			[workspaceId, after],
		)
	).rows.map((row) => Number(row.seq));

const publishedSeq = async (workspaceId: string) =>
	Number(
		(
			await pool.query<{ published_seq: string }>(
				"select published_seq from public.realtime_publish_cursors where workspace_id = $1",
				[workspaceId],
			)
		).rows[0]?.published_seq ?? 0,
	);

const channelOf = async (workspaceId: string) =>
	`/ws/${workspaceId}/${
		(
			await pool.query<{ channel_key: string }>(
				"select channel_key from public.realtime_workspace_state where workspace_id = $1",
				[workspaceId],
			)
		).rows[0].channel_key
	}`;

const publishedFor = (channel: string) =>
	frames.filter((frame) => frame.channel === channel).flatMap((f) => f.seqs);

const range = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, i) => from + i);

const insertDraft = async (db: Db, ws: SeededWorkspace) =>
	(
		await db.query<{ id: string }>(
			`insert into public.message_drafts (workspace_id, conversation_id, source, content, status)
			 values ($1, $2, 'human', 'synthetic draft body', 'pending') returning id`,
			[ws.workspaceId, ws.conversationId],
		)
	).rows[0].id;

/** One committed write of a mixed workload; returns after it committed. */
const mixedWrite = async (ws: SeededWorkspace, step: number) => {
	switch (step % 5) {
		case 0:
			await seedMessage(pool, ws, {
				direction: "inbound",
				status: "delivered",
			});
			return;
		case 1: {
			const message = await seedMessage(pool, ws, {
				direction: "outbound",
				status: "queued",
			});
			await pool.query(
				"update public.messages set status = 'sent' where id = $1",
				[message.id],
			);
			return;
		}
		case 2:
			await pool.query(
				"update public.conversations set unread_count = unread_count + 1 where id = $1",
				[ws.conversationId],
			);
			return;
		case 3: {
			const draftId = await insertDraft(pool, ws);
			await pool.query(
				"update public.message_drafts set status = 'rejected' where id = $1",
				[draftId],
			);
			return;
		}
		default: {
			// A rolled-back transaction commits nothing and must publish nothing.
			const client = await pool.connect();
			try {
				await client.query("begin");
				await seedMessage(client, ws, {
					direction: "inbound",
					status: "delivered",
				});
				await client.query("rollback");
			} finally {
				client.release();
			}
		}
	}
};

beforeAll(() => {
	previousBackend = process.env.REALTIME_BACKEND;
	process.env.REALTIME_BACKEND = "both";
});

beforeEach(() => {
	resetRealtimeRelayForTests();
	resetRealtimeRelayWiringForTests();
	setRealtimeRelayRuntimeForTests({ createPublisher: () => publisher });
	frames.length = 0;
});

afterAll(async () => {
	await realtimeRelayIdle();
	resetRealtimeRelayForTests();
	await setCapture(false);
	for (const ws of seeded) await dropWorkspace(pool, ws.workspaceId);
	await pool.end();
	if (previousBackend === undefined) delete process.env.REALTIME_BACKEND;
	else process.env.REALTIME_BACKEND = previousBackend;
});

describe("realtime relay wiring (real Postgres, fake AppSync)", () => {
	it("(a) every committed change of a mixed workload is published exactly once, in seq order, contiguous", async () => {
		const ws = await freshWorkspace();
		for (let step = 0; step < 40; step += 1) {
			await mixedWrite(ws, step);
			// The producer hook, called after the write committed.
			await scheduleRealtimeFlushForWorkspace(ws.workspaceId, () => service);
		}
		await realtimeRelayIdle();
		// Anything a flight left behind (dirty marks after the pass cap) is the
		// sweep's; run it the way the worker does (after the minimum age).
		await new Promise((resolve) => setTimeout(resolve, 2100));
		await runRealtimeRelaySweepTick(service, { publisher });

		const head = await lastSeq(ws.workspaceId);
		expect(head).toBeGreaterThanOrEqual(40);
		expect(await committedSeqs(ws.workspaceId)).toEqual(range(1, head));
		const channel = await channelOf(ws.workspaceId);
		expect(publishedFor(channel)).toEqual(range(1, head));
		for (const frame of frames.filter((f) => f.channel === channel)) {
			expect(frame.seqs).toEqual(range(frame.seqs[0], frame.seqs.at(-1) ?? 0));
		}
		expect(await publishedSeq(ws.workspaceId)).toBe(head);
	});

	it("(b) a crash between publish and complete re-publishes the same seqs: duplicates only, no loss", async () => {
		const ws = await freshWorkspace();
		for (let step = 0; step < 6; step += 1) await mixedWrite(ws, step);
		const head = await lastSeq(ws.workspaceId);
		const channel = await channelOf(ws.workspaceId);

		// The process dies after the publish: complete and release never run.
		const crashing: RealtimeRpcClient = {
			rpc: (fn, args) => {
				if (
					fn === "realtime_complete_publish" ||
					fn === "realtime_release_publish"
				) {
					return Promise.reject(new Error("process crashed"));
				}
				return service.rpc(fn, args);
			},
		};
		const crashed = await flushWorkspaceChanges({
			db: crashing,
			publisher,
			workspaceId: ws.workspaceId,
			owner: "rt3-crashed-process",
			leaseSeconds: 1,
		});
		expect(crashed.status).toBe("error");
		expect(publishedFor(channel)).toEqual(range(1, head));
		expect(await publishedSeq(ws.workspaceId)).toBe(0);

		// Another process takes over after the lease expired.
		await new Promise((resolve) => setTimeout(resolve, 1200));
		const takeover = await flushWorkspaceChanges({
			db: service,
			publisher,
			workspaceId: ws.workspaceId,
			owner: "rt3-takeover-process",
		});
		expect(takeover).toMatchObject({ status: "published", publishedSeq: head });
		expect(publishedFor(channel)).toEqual([
			...range(1, head),
			...range(1, head),
		]);
		expect(await publishedSeq(ws.workspaceId)).toBe(head);
	});

	it("(c) a hook-less write (direct SQL) is picked up by the sweep tick after the minimum age", async () => {
		const ws = await freshWorkspace();
		await seedMessage(pool, ws, { direction: "inbound", status: "delivered" });
		const head = await lastSeq(ws.workspaceId);
		const channel = await channelOf(ws.workspaceId);

		const early = await runRealtimeRelaySweepTick(service, { publisher });
		expect(early.status).toBe("ran");
		expect(publishedFor(channel)).toEqual([]);

		await new Promise((resolve) => setTimeout(resolve, 2100));
		const late = await runRealtimeRelaySweepTick(service, { publisher });
		expect(late.status).toBe("ran");
		expect(publishedFor(channel)).toEqual(range(1, head));
		expect(await publishedSeq(ws.workspaceId)).toBe(head);
	});

	it("(d) concurrent flushers of one workspace never lose a change", async () => {
		const ws = await freshWorkspace();
		const writers = Array.from({ length: 8 }, async (_, writer) => {
			for (let step = 0; step < 6; step += 1) {
				await seedMessage(pool, ws, {
					direction: "inbound",
					status: "delivered",
				});
				// Half the writers flush as separate processes (own lease owner),
				// half through this process's single-flight hook.
				if (writer % 2 === 0) {
					await flushWorkspaceChanges({
						db: service,
						publisher,
						workspaceId: ws.workspaceId,
						owner: `rt3-process-${writer}`,
					});
				} else {
					await scheduleRealtimeFlushForWorkspace(
						ws.workspaceId,
						() => service,
					);
				}
			}
		});
		await Promise.all(writers);
		await realtimeRelayIdle();
		await flushWorkspaceChanges({
			db: service,
			publisher,
			workspaceId: ws.workspaceId,
			owner: "rt3-final",
		});

		const head = await lastSeq(ws.workspaceId);
		expect(head).toBe(48);
		const seen = publishedFor(await channelOf(ws.workspaceId));
		expect([...new Set(seen)].sort((a, b) => a - b)).toEqual(range(1, head));
		expect(seen).toHaveLength(head);
		expect(await publishedSeq(ws.workspaceId)).toBe(head);
	});

	it("(e) the catch-up reader returns exactly the caller workspace's rows after N", async () => {
		const a = await freshWorkspace();
		const b = await freshWorkspace();
		for (let step = 0; step < 12; step += 1) {
			await mixedWrite(a, step);
			await mixedWrite(b, step + 1);
		}
		const headA = await lastSeq(a.workspaceId);
		const after = 3;
		const outcome = await readRealtimeChangesSince(
			{ workspaceId: a.workspaceId, after, limit: 500 },
			service,
		);
		expect(outcome.kind).toBe("ok");
		if (outcome.kind !== "ok") return;
		expect(outcome.body.workspaceId).toBe(a.workspaceId);
		expect(outcome.body.changes.map((c) => c.seq)).toEqual(
			await committedSeqs(a.workspaceId, after),
		);
		expect(outcome.body).toMatchObject({
			after,
			nextAfter: headA,
			hasMore: false,
			headSeq: headA,
		});
		const text = JSON.stringify(outcome.body);
		expect(text).not.toContain(b.workspaceId);
		expect(text).not.toContain(b.conversationId);

		// Paging: limit 2 → hasMore, nextAfter = after + 2.
		const page = await readRealtimeChangesSince(
			{ workspaceId: a.workspaceId, after, limit: 2 },
			service,
		);
		expect(page).toMatchObject({
			kind: "ok",
			body: { nextAfter: after + 2, hasMore: true },
		});

		// Pruned history: after < min_retained - 1 is expired (410), the
		// boundary itself is not.
		await pool.query(
			"delete from public.realtime_changes where workspace_id = $1 and seq <= 5",
			[a.workspaceId],
		);
		await expect(
			readRealtimeChangesSince(
				{ workspaceId: a.workspaceId, after: 4, limit: 500 },
				service,
			),
		).resolves.toEqual({ kind: "expired", headSeq: headA });
		await expect(
			readRealtimeChangesSince(
				{ workspaceId: a.workspaceId, after: 5, limit: 500 },
				service,
			),
		).resolves.toMatchObject({ kind: "ok", body: { headSeq: headA } });
	});
});
