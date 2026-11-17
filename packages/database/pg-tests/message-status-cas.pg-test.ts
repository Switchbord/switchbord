// BORD-1087 (T1) / BORD-1093 (MSG-13, flag MESSAGE_STATUS_CAS): the guarded
// status write against real Postgres row locking (EvalPlanQual re-check under
// READ COMMITTED), through the real PostgREST and the production adapter.
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { applyProviderStatusUpdate } from "../src/adapters/messages";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	type SeededWorkspace,
	seedMessage,
	seedOutboundMessage,
	seedWorkspace,
	waitForLockWaiter,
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

const messageRow = async (id: string) =>
	(
		await pool.query<{
			status: string;
			payload: Record<string, unknown>;
			updated_at: Date;
		}>(
			"select status, payload, updated_at from public.messages where id = $1",
			[id],
		)
	).rows[0];

const status = (providerMessageId: string, value: string, at: string) => ({
	providerMessageId,
	status: value,
	timestamp: at,
	raw: { id: providerMessageId, status: value },
});

afterEach(() => {
	vi.unstubAllEnvs();
});

afterAll(async () => {
	for (const ws of seeded) await dropWorkspace(pool, ws.workspaceId);
	await pool.end();
});

/**
 * Deterministic race: a concurrent writer has already moved the row to `read`
 * but not committed when the adapter applies a stale `delivered`. The adapter's
 * read sees `sent`, its UPDATE then waits on the row lock, and runs after the
 * concurrent writer commits.
 */
const raceStaleDelivered = async (flag: "true" | "false") => {
	vi.stubEnv("MESSAGE_STATUS_CAS", flag);
	const ws = await freshWorkspace();
	const message = await seedOutboundMessage(pool, ws, "sent");
	const writer = await pool.connect();
	try {
		await writer.query("begin");
		await writer.query(
			`update public.messages
			 set status = 'read', payload = payload || '{"lastProviderStatus":"read"}'::jsonb
			 where id = $1`,
			[message.id],
		);
		const pending = applyProviderStatusUpdate(rest, ws.workspaceId, {
			...status(
				message.providerMessageId,
				"delivered",
				"2026-11-17T01:00:00.000Z",
			),
		});
		await waitForLockWaiter(pool, '"messages"');
		await writer.query("commit");
		await pending;
		writer.release();
	} catch (error) {
		// Never hand a connection with an open transaction back to the pool.
		writer.release(true);
		throw error;
	}
	return messageRow(message.id);
};

/**
 * Same-status race (review N1): a concurrent writer merges a payload key while
 * the status stays `sent`, and has not committed when the adapter applies
 * `delivered`. The status predicate still matches after the writer commits, so
 * only the `updated_at` predicate (bumped by trg_messages_updated_at) can make
 * the adapter's CAS lose, re-read and keep the writer's key.
 */
const raceSameStatusPayloadMerge = async (flag: "true" | "false") => {
	vi.stubEnv("MESSAGE_STATUS_CAS", flag);
	const ws = await freshWorkspace();
	// A past updated_at, so the writer's trigger bump always changes it.
	const message = await seedMessage(pool, ws, {
		direction: "outbound",
		status: "sent",
		updatedAt: "2026-01-01 00:00:00.123456+00",
	});
	const writer = await pool.connect();
	try {
		await writer.query("begin");
		await writer.query(
			`update public.messages
			 set payload = payload || '{"concurrent":"x"}'::jsonb
			 where id = $1`,
			[message.id],
		);
		const pending = applyProviderStatusUpdate(rest, ws.workspaceId, {
			...status(
				message.providerMessageId,
				"delivered",
				"2026-11-17T01:00:00.000Z",
			),
		});
		await waitForLockWaiter(pool, '"messages"');
		await writer.query("commit");
		await pending;
		writer.release();
	} catch (error) {
		writer.release(true);
		throw error;
	}
	return messageRow(message.id);
};

describe("MESSAGE_STATUS_CAS (real Postgres + PostgREST)", () => {
	it("flag on: a same-status concurrent payload merge survives (updated_at predicate)", async () => {
		const row = await raceSameStatusPayloadMerge("true");
		expect(row.status).toBe("delivered");
		expect(row.payload.concurrent).toBe("x");
		expect(row.payload.lastProviderStatus).toBe("delivered");
		expect(row.payload.operatorNote).toBe("keep-me");
	});

	it("flag off (legacy, RED evidence): the same-status race drops the concurrent payload key", async () => {
		const row = await raceSameStatusPayloadMerge("false");
		expect(row.status).toBe("delivered");
		expect(row.payload.concurrent).toBeUndefined();
	});

	it("flag on: the stale loser's CAS update matches 0 rows and read never regresses", async () => {
		const row = await raceStaleDelivered("true");
		expect(row.status).toBe("read");
		expect(row.payload.lastProviderStatus).toBe("read");
		expect(row.payload.operatorNote).toBe("keep-me");
	});

	it("flag off (legacy, RED evidence): the same race regresses read → delivered", async () => {
		const row = await raceStaleDelivered("false");
		expect(row.status).toBe("delivered");
	});

	it("flag on: delivered and read applied concurrently 25× always end read", async () => {
		vi.stubEnv("MESSAGE_STATUS_CAS", "true");
		const ws = await freshWorkspace();
		const messages = await Promise.all(
			Array.from({ length: 25 }, () => seedOutboundMessage(pool, ws, "sent")),
		);
		await Promise.all(
			messages.flatMap((message, index) => {
				const pair = [
					applyProviderStatusUpdate(
						rest,
						ws.workspaceId,
						status(
							message.providerMessageId,
							"delivered",
							"2026-11-17T01:00:01.000Z",
						),
					),
					applyProviderStatusUpdate(
						rest,
						ws.workspaceId,
						status(
							message.providerMessageId,
							"read",
							"2026-11-17T01:00:02.000Z",
						),
					),
				];
				return index % 2 === 0 ? pair : pair.reverse();
			}),
		);
		const rows = await pool.query<{ status: string; n: number }>(
			"select status, count(*)::int as n from public.messages where workspace_id = $1 group by status",
			[ws.workspaceId],
		);
		expect(rows.rows).toEqual([{ status: "read", n: 25 }]);
		const events = await pool.query<{ n: number }>(
			"select count(*)::int as n from public.message_events where workspace_id = $1 and event_type = 'provider.read'",
			[ws.workspaceId],
		);
		expect(events.rows[0].n).toBe(25);
	});

	it("SQL level: a CAS UPDATE with a stale (status, updated_at) pair updates 0 rows", async () => {
		const ws = await freshWorkspace();
		// A microsecond value, so the JS Date pitfall below is deterministic.
		const message = await seedMessage(pool, ws, {
			direction: "outbound",
			status: "sent",
			updatedAt: "2026-11-17 01:00:00.123456+00",
		});
		const exact = (
			await pool.query<{ ts: string }>(
				"select updated_at::text as ts from public.messages where id = $1",
				[message.id],
			)
		).rows[0].ts;
		// Pitfall guard: updated_at has microseconds; a value round-tripped
		// through a JS Date (milliseconds) never matches, so the CAS must keep
		// the exact string PostgREST returned (as the adapter does).
		const before = await messageRow(message.id);
		const viaJsDate = await pool.query(
			"update public.messages set status = 'read' where id = $1 and status = 'sent' and updated_at = $2",
			[message.id, before.updated_at],
		);
		expect(viaJsDate.rowCount).toBe(0);
		const winner = await pool.query(
			"update public.messages set status = 'read' where id = $1 and status = 'sent' and updated_at = $2",
			[message.id, exact],
		);
		expect(winner.rowCount).toBe(1);
		const loser = await pool.query(
			"update public.messages set status = 'delivered' where id = $1 and status = 'sent' and updated_at = $2",
			[message.id, exact],
		);
		expect(loser.rowCount).toBe(0);
		expect((await messageRow(message.id)).status).toBe("read");
	});
});
