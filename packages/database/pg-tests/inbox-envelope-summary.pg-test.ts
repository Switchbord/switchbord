// v0.18.214: the inbox envelope refresh, the thread page and the inbox summary
// against real Postgres and the real PostgREST: the `.in("id")` read, the
// one-row preview of a long thread, mark-read and the summary's head counts
// and `or()` window filter. (The harness PostgREST has no max_rows; the
// 1000-row cut of the old full-thread read is covered by
// conversations-envelope.test.ts.) All ids, numbers and names are synthetic
// (+1 555 01xx fictional range).
import { afterAll, describe, expect, it, vi } from "vitest";
import {
	getInboxSummaryFromSupabase,
	listConversationEnvelopesByIdsFromSupabase,
	listConversationMessagesFromSupabase,
} from "../src/adapters/conversations";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	type SeededWorkspace,
	seedWorkspace,
} from "./harness";

vi.mock("../src/broadcast", () => ({ broadcastEvent: vi.fn() }));

const pool = createPool(5);
const rest = createRestClient("service_role");
const seeded: SeededWorkspace[] = [];

const freshWorkspace = async () => {
	const ws = await seedWorkspace(pool);
	seeded.push(ws);
	return ws;
};

afterAll(async () => {
	for (const ws of seeded) await dropWorkspace(pool, ws.workspaceId);
	await pool.end();
}, 120_000);

/** `count` messages, one second apart, the newest last. */
const seedThread = async (
	ws: SeededWorkspace,
	conversationId: string,
	count: number,
) => {
	await pool.query(
		`insert into public.messages
		   (workspace_id, conversation_id, channel_id, contact_id, direction, status,
		    body, payload, created_at, updated_at)
		 select $1, $2, $3, $4,
		        (case when n % 2 = 0 then 'inbound' else 'outbound' end)::public.message_direction,
		        'delivered', 'message ' || n, '{}'::jsonb,
		        timestamptz '2026-11-01 00:00:00+00' + n * interval '1 second',
		        timestamptz '2026-11-01 00:00:00+00' + n * interval '1 second'
		   from generate_series(0, $5::int - 1) as n`,
		[ws.workspaceId, conversationId, ws.channelId, ws.contactId, count],
	);
};

const addConversation = async (
	ws: SeededWorkspace,
	columns: Record<string, unknown> = {},
): Promise<string> => {
	const names = [
		"workspace_id",
		"channel_id",
		"contact_id",
		...Object.keys(columns),
	];
	const values = [
		ws.workspaceId,
		ws.channelId,
		ws.contactId,
		...Object.values(columns),
	];
	const result = await pool.query<{ id: string }>(
		`insert into public.conversations (${names.join(", ")})
		 values (${names.map((_, index) => `$${index + 1}`).join(", ")}) returning id`,
		values,
	);
	return result.rows[0].id;
};

describe("envelope refresh (real PostgREST)", () => {
	it("returns the newest message of a 1,500-message thread and clears markReadId", async () => {
		const ws = await freshWorkspace();
		await pool.query(
			"update public.conversations set unread_count = 3 where id = $1",
			[ws.conversationId],
		);
		await seedThread(ws, ws.conversationId, 1_500);
		const other = await addConversation(ws);
		await seedThread(ws, other, 2);

		const envelopes = await listConversationEnvelopesByIdsFromSupabase(
			rest,
			ws.workspaceId,
			[other, ws.conversationId],
			{ markReadId: ws.conversationId },
		);

		expect(envelopes.map((conversation) => conversation.id)).toEqual([
			other,
			ws.conversationId,
		]);
		const long = envelopes[1];
		expect(long?.messages.map((message) => message.body)).toEqual([
			"message 1499",
		]);
		expect(long?.unreadCount).toBe(0);
		const stored = await pool.query<{ unread_count: number }>(
			"select unread_count from public.conversations where id = $1",
			[ws.conversationId],
		);
		expect(stored.rows[0]?.unread_count).toBe(0);
	});

	it("never returns another workspace's conversation", async () => {
		const ws = await freshWorkspace();
		const intruder = await freshWorkspace();

		expect(
			await listConversationEnvelopesByIdsFromSupabase(
				rest,
				ws.workspaceId,
				[intruder.conversationId],
				{ markReadId: intruder.conversationId },
			),
		).toEqual([]);
	});
});

describe("thread page (real PostgREST)", () => {
	it("returns null for a conversation of another workspace", async () => {
		const ws = await freshWorkspace();
		const owner = await freshWorkspace();
		await seedThread(owner, owner.conversationId, 3);

		expect(
			await listConversationMessagesFromSupabase(rest, {
				workspaceId: ws.workspaceId,
				conversationId: owner.conversationId,
				limit: 10,
			}),
		).toBeNull();
		const page = await listConversationMessagesFromSupabase(rest, {
			workspaceId: owner.workspaceId,
			conversationId: owner.conversationId,
			limit: 2,
		});
		expect(page?.messages.map((message) => message.body)).toEqual([
			"message 1",
			"message 2",
		]);
	});
});

describe("inbox summary (real PostgREST)", () => {
	it("counts only the workspace's rows, in the mapConversationStatus buckets", async () => {
		const ws = await freshWorkspace();
		const other = await freshWorkspace();
		const hourAgo = new Date(Date.now() - 3_600_000).toISOString();
		const inAnHour = new Date(Date.now() + 3_600_000).toISOString();
		// ws.conversationId: open, no closes_at, state open → open
		await addConversation(ws, {
			service_window_closes_at: inAnHour,
			unread_count: 2,
		});
		await addConversation(ws, {
			service_window_closes_at: hourAgo,
			service_window_state: "template_only",
			unread_count: 1,
		});
		await addConversation(ws, { status: "waiting" });
		await addConversation(ws, { status: "resolved" });
		await pool.query(
			"update public.conversations set archived_at = now(), unread_count = 40 where id = $1",
			[await addConversation(ws)],
		);
		await addConversation(other, { unread_count: 9 });
		for (const target of [ws, other, other]) {
			await pool.query(
				`insert into public.templates (workspace_id, name, locale, category)
				 values ($1, 'synthetic_' || substr(md5(random()::text), 1, 8), 'en', 'utility')`,
				[target.workspaceId],
			);
			await pool.query(
				`insert into public.campaigns (workspace_id, channel_id, name, status)
				 values ($1, $2, 'synthetic', 'running')`,
				[target.workspaceId, target.channelId],
			);
		}

		const summary = await getInboxSummaryFromSupabase(rest, ws.workspaceId);

		expect(summary).toEqual({
			totalConversations: 5,
			openConversations: 2,
			pendingConversations: 1,
			templateOnlyConversations: 1,
			resolvedConversations: 1,
			unreadMessages: 3,
			contactCount: 1,
			templateCount: 1,
			activeCampaignCount: 1,
		});
	});
});
