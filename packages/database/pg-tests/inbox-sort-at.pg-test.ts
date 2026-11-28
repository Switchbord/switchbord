// v0.18.205: conversations.inbox_sort_at (migration 20261128010000) against
// real Postgres and the real PostgREST: the messages trigger, the batch
// backfill, the label/assignee RPC and the two-tier keyset page. All ids,
// numbers and names are synthetic (+1 555 01xx fictional range).
import { randomUUID } from "node:crypto";
import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	listConversationsFromSupabase,
	listConversationsKeyset,
} from "../src/adapters/conversations";
import {
	type InboxSortKeyCursor,
	listInboxSortKeyPage,
	resetInboxSortKeyAvailabilityForTests,
} from "../src/adapters/conversations-inbox-sort";
import { findOrCreateConversation } from "../src/adapters/messages";
import {
	createPool,
	createRestClient,
	dropWorkspace,
	type SeededWorkspace,
	seedWorkspace,
} from "./harness";

vi.mock("../src/broadcast", () => ({ broadcastEvent: vi.fn() }));

const pool = createPool(10);
const rest = createRestClient("service_role");
const seeded: SeededWorkspace[] = [];

const freshWorkspace = async () => {
	const ws = await seedWorkspace(pool);
	seeded.push(ws);
	return ws;
};

// The trigger ships switched off (inbox_sort_settings.trigger_enabled =
// false). This suite switches it on for its own run, and back off after.
const setTriggerEnabled = async (enabled: boolean) => {
	await pool.query(
		"update public.inbox_sort_settings set trigger_enabled = $1, updated_at = now() where id",
		[enabled],
	);
};

beforeAll(async () => {
	await setTriggerEnabled(true);
});

beforeEach(() => {
	resetInboxSortKeyAvailabilityForTests();
});

afterEach(() => {
	vi.unstubAllEnvs();
});

// The flooded workspace cascades ~60k rows on delete.
afterAll(async () => {
	await setTriggerEnabled(false);
	for (const ws of seeded) await dropWorkspace(pool, ws.workspaceId);
	await pool.end();
}, 300_000);

type MessageKind =
	| "inbound"
	| "campaign"
	| "legacy-campaign"
	| "operator"
	| "composer-template";

const insertMessage = async (
	ws: { workspaceId: string; channelId: string },
	conversation: { id: string; contactId: string },
	kind: MessageKind,
	createdAt: string,
	db: Pick<typeof pool, "query"> = pool,
): Promise<string> => {
	const outbound = kind !== "inbound";
	const clientMessageId =
		kind === "campaign"
			? `campaign-recipient:${randomUUID()}`
			: `client-${randomUUID()}`;
	const authorLabel =
		kind === "inbound"
			? "Customer"
			: kind === "campaign" || kind === "legacy-campaign"
				? "Campaign"
				: "Operator One";
	const sendMode =
		kind === "campaign" ||
		kind === "legacy-campaign" ||
		kind === "composer-template"
			? "template"
			: "freeform";
	const inserted = await db.query<{ id: string }>(
		`insert into public.messages
		   (workspace_id, conversation_id, channel_id, contact_id, direction, status,
		    client_message_id, author_label, send_mode, body, created_at)
		 values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'synthetic body', $10::timestamptz)
		 returning id`,
		[
			ws.workspaceId,
			conversation.id,
			ws.channelId,
			conversation.contactId,
			outbound ? "outbound" : "inbound",
			outbound ? "sent" : "delivered",
			clientMessageId,
			authorLabel,
			sendMode,
			createdAt,
		],
	);
	return inserted.rows[0].id;
};

let phoneSequence = 0;
const insertConversation = async (
	ws: { workspaceId: string; channelId: string },
	lastMessageAt: string,
): Promise<{ id: string; contactId: string }> => {
	phoneSequence += 1;
	const contact = await pool.query<{ id: string }>(
		`insert into public.contacts (workspace_id, phone_e164, external_reference_id)
		 values ($1, $2, $3) returning id`,
		[
			ws.workspaceId,
			`+1555019${String(phoneSequence).padStart(4, "0")}`,
			`ext-${randomUUID()}`,
		],
	);
	const conversation = await pool.query<{ id: string }>(
		`insert into public.conversations (workspace_id, channel_id, contact_id, last_message_at)
		 values ($1, $2, $3, $4::timestamptz) returning id`,
		[ws.workspaceId, ws.channelId, contact.rows[0].id, lastMessageAt],
	);
	return { id: conversation.rows[0].id, contactId: contact.rows[0].id };
};

const sortAtOf = async (conversationId: string): Promise<string | null> => {
	const result = await pool.query<{ inbox_sort_at: Date | null }>(
		"select inbox_sort_at from public.conversations where id = $1",
		[conversationId],
	);
	const value = result.rows[0]?.inbox_sort_at;
	return value ? value.toISOString() : null;
};

describe("trg_messages_advance_inbox_sort_at", () => {
	it("leaves a conversation created by a campaign send without a sort key", async () => {
		const ws = await freshWorkspace();
		const conversation = await insertConversation(
			ws,
			"2026-11-20T10:00:00.000Z",
		);
		await insertMessage(
			ws,
			conversation,
			"campaign",
			"2026-11-20T10:00:00.050Z",
		);
		// A campaign message from before the recipient client id existed.
		await insertMessage(
			ws,
			conversation,
			"legacy-campaign",
			"2026-05-01T10:05:00.000Z",
		);
		expect(await sortAtOf(conversation.id)).toBeNull();
	});

	it("treats a later template by an operator named Campaign as a 1:1 send", async () => {
		const ws = await freshWorkspace();
		const conversation = await insertConversation(
			ws,
			"2026-11-20T10:00:00.000Z",
		);
		// Same author and send mode as a legacy campaign message, after the
		// 2026-05-15 cutoff: only the recipient client id marks a campaign.
		await insertMessage(
			ws,
			conversation,
			"legacy-campaign",
			"2026-11-20T10:05:00.000Z",
		);
		expect(await sortAtOf(conversation.id)).toBe("2026-11-20T10:05:00.000Z");
	});

	it("does nothing while switched off (the default after the migration)", async () => {
		const ws = await freshWorkspace();
		const conversation = await insertConversation(
			ws,
			"2026-11-20T09:00:00.000Z",
		);
		await setTriggerEnabled(false);
		try {
			await insertMessage(
				ws,
				conversation,
				"inbound",
				"2026-11-20T09:00:00.000Z",
			);
			expect(await sortAtOf(conversation.id)).toBeNull();
		} finally {
			await setTriggerEnabled(true);
		}
	});

	it("advances on an inbound message, a 1:1 operator reply and a composer template send", async () => {
		const ws = await freshWorkspace();
		const conversation = await insertConversation(
			ws,
			"2026-11-20T09:00:00.000Z",
		);
		await insertMessage(
			ws,
			conversation,
			"inbound",
			"2026-11-20T09:00:00.000Z",
		);
		expect(await sortAtOf(conversation.id)).toBe("2026-11-20T09:00:00.000Z");
		await insertMessage(
			ws,
			conversation,
			"operator",
			"2026-11-20T09:10:00.000Z",
		);
		expect(await sortAtOf(conversation.id)).toBe("2026-11-20T09:10:00.000Z");
		await insertMessage(
			ws,
			conversation,
			"composer-template",
			"2026-11-20T09:20:00.000Z",
		);
		expect(await sortAtOf(conversation.id)).toBe("2026-11-20T09:20:00.000Z");
	});

	it("keeps an existing conversation's position when a campaign send lands, and moves it on the reply", async () => {
		const ws = await freshWorkspace();
		const conversation = await insertConversation(
			ws,
			"2026-10-01T08:00:00.000Z",
		);
		await insertMessage(
			ws,
			conversation,
			"inbound",
			"2026-10-01T08:00:00.000Z",
		);
		await insertMessage(
			ws,
			conversation,
			"campaign",
			"2026-11-20T10:00:00.050Z",
		);
		expect(await sortAtOf(conversation.id)).toBe("2026-10-01T08:00:00.000Z");
		await insertMessage(
			ws,
			conversation,
			"inbound",
			"2026-11-20T10:07:00.000Z",
		);
		expect(await sortAtOf(conversation.id)).toBe("2026-11-20T10:07:00.000Z");
	});

	it("never moves the sort key backwards", async () => {
		const ws = await freshWorkspace();
		const conversation = await insertConversation(
			ws,
			"2026-11-20T09:00:00.000Z",
		);
		await insertMessage(
			ws,
			conversation,
			"inbound",
			"2026-11-20T09:00:00.000Z",
		);
		await insertMessage(
			ws,
			conversation,
			"operator",
			"2026-11-19T09:00:00.000Z",
		);
		expect(await sortAtOf(conversation.id)).toBe("2026-11-20T09:00:00.000Z");
	});
});

describe("trigger with realtime change capture", () => {
	const setCapture = async (enabled: boolean) => {
		await pool.query(
			"update public.realtime_capture_settings set enabled = $1, updated_at = now() where id",
			[enabled],
		);
	};
	const changeRows = async (workspaceId: string) =>
		(
			await pool.query<{
				seq: number;
				type: string;
				entity_id: string;
				fields: { changed?: string[] };
			}>(
				`select seq::int as seq, type, entity_id, fields
				   from public.realtime_changes where workspace_id = $1 order by seq`,
				[workspaceId],
			)
		).rows;

	it("records an advance as conversation.updated (changed: inbox_sort_at) after its message.created; a campaign send records none", async () => {
		await setCapture(false);
		const ws = await freshWorkspace();
		const conversation = { id: ws.conversationId, contactId: ws.contactId };
		await setCapture(true);
		try {
			const inboundId = await insertMessage(
				ws,
				conversation,
				"inbound",
				"2026-11-20T09:00:00.000Z",
			);
			const campaignId = await insertMessage(
				ws,
				conversation,
				"campaign",
				"2026-11-20T10:00:00.050Z",
			);
			const rows = await changeRows(ws.workspaceId);
			expect(rows.map((row) => [row.seq, row.type, row.entity_id])).toEqual([
				[1, "message.created", inboundId],
				[2, "conversation.updated", ws.conversationId],
				[3, "message.created", campaignId],
			]);
			expect(rows[1]?.fields.changed).toEqual(["inbox_sort_at"]);
		} finally {
			await setCapture(false);
		}
	});

	// Finding 2(b)/(c): the inbound path's conversation update writes the key
	// itself, so the trigger's UPDATE matches no row and adds no write.
	const inboundThroughAdapter = async (flagOn: boolean) => {
		if (flagOn) vi.stubEnv("INBOX_SORT_KEY", "inbox_sort_at");
		await setCapture(false);
		const ws = await freshWorkspace();
		await setCapture(true);
		const timestamp = "2026-11-20T09:00:00.000Z";
		try {
			await findOrCreateConversation(rest, {
				workspaceId: ws.workspaceId,
				channelId: ws.channelId,
				contactId: ws.contactId,
				timestamp,
			});
			// The inbound message is stored with the provider timestamp, the
			// same value written to last_message_at (and now inbox_sort_at).
			await insertMessage(
				ws,
				{ id: ws.conversationId, contactId: ws.contactId },
				"inbound",
				timestamp,
			);
			return {
				rows: await changeRows(ws.workspaceId),
				sortAt: await sortAtOf(ws.conversationId),
			};
		} finally {
			await setCapture(false);
		}
	};

	it("adds no conversation write on the inbound path once it writes the key itself", async () => {
		const withoutAppWrite = await inboundThroughAdapter(false);
		expect(withoutAppWrite.rows.map((row) => row.type)).toEqual([
			"conversation.updated",
			"message.created",
			"conversation.updated",
		]);
		const withAppWrite = await inboundThroughAdapter(true);
		expect(withAppWrite.rows.map((row) => row.type)).toEqual([
			"conversation.updated",
			"message.created",
		]);
		expect(withAppWrite.rows[0]?.fields.changed).toContain("inbox_sort_at");
		expect(withAppWrite.sortAt).toBe("2026-11-20T09:00:00.000Z");
		expect(withoutAppWrite.sortAt).toBe("2026-11-20T09:00:00.000Z");
	});

	it("takes the conversation row at commit only: concurrent message writers and a conversation update never wait on each other", async () => {
		await setCapture(false);
		const ws = await freshWorkspace();
		const conversation = { id: ws.conversationId, contactId: ws.contactId };
		await setCapture(true);
		const sender = await pool.connect();
		const webhook = await pool.connect();
		try {
			for (const client of [sender, webhook]) {
				await client.query("begin");
				await client.query("set local lock_timeout = '2s'");
			}
			await insertMessage(
				ws,
				conversation,
				"operator",
				"2026-11-20T09:00:00.000Z",
				sender,
			);
			await insertMessage(
				ws,
				conversation,
				"inbound",
				"2026-11-20T09:05:00.000Z",
				webhook,
			);
			// The inbound path updates the conversation while the sender's
			// message transaction is still open: no row lock is held yet.
			await webhook.query(
				"update public.conversations set unread_count = unread_count + 1 where id = $1",
				[ws.conversationId],
			);
			await webhook.query("commit");
			await sender.query("commit");
			expect(await sortAtOf(ws.conversationId)).toBe(
				"2026-11-20T09:05:00.000Z",
			);
		} finally {
			await sender.query("rollback").catch(() => undefined);
			await webhook.query("rollback").catch(() => undefined);
			sender.release();
			webhook.release();
			await setCapture(false);
		}
	});
});

describe("backfill_conversation_inbox_sort_at", () => {
	it("sets each conversation to its latest non-campaign message, in batches, without moving keys backwards", async () => {
		const ws = await freshWorkspace();
		const replied = await insertConversation(ws, "2026-11-20T10:00:00.000Z");
		await insertMessage(ws, replied, "inbound", "2026-11-18T08:00:00.000Z");
		await insertMessage(ws, replied, "campaign", "2026-11-20T10:00:00.050Z");
		const campaignOnly = await insertConversation(
			ws,
			"2026-11-20T10:00:00.000Z",
		);
		await insertMessage(
			ws,
			campaignOnly,
			"campaign",
			"2026-11-20T10:00:00.050Z",
		);
		const operatorLast = await insertConversation(
			ws,
			"2026-11-19T12:00:00.000Z",
		);
		await insertMessage(
			ws,
			operatorLast,
			"inbound",
			"2026-11-19T11:00:00.000Z",
		);
		await insertMessage(
			ws,
			operatorLast,
			"operator",
			"2026-11-19T12:00:00.000Z",
		);
		const ahead = await insertConversation(ws, "2026-11-19T12:00:00.000Z");
		await insertMessage(ws, ahead, "inbound", "2026-11-19T12:00:00.000Z");

		// Simulate rows that predate the migration: no sort key yet. One row
		// already carries a newer key (written by the trigger meanwhile).
		await pool.query(
			"update public.conversations set inbox_sort_at = null where workspace_id = $1",
			[ws.workspaceId],
		);
		await pool.query(
			"update public.conversations set inbox_sort_at = '2026-11-21T00:00:00Z' where id = $1",
			[ahead.id],
		);

		// Run the documented loop with a tiny batch so it takes several calls.
		let after: string | null = null;
		let calls = 0;
		for (;;) {
			const result: { rows: Array<{ next: string | null }> } = await pool.query(
				"select public.backfill_conversation_inbox_sort_at($1::uuid, 2) as next",
				[after],
			);
			calls += 1;
			const next = result.rows[0]?.next ?? null;
			if (next === null) break;
			after = next;
			if (calls > 10_000) throw new Error("backfill did not terminate");
		}
		expect(calls).toBeGreaterThan(1);

		expect(await sortAtOf(replied.id)).toBe("2026-11-18T08:00:00.000Z");
		expect(await sortAtOf(campaignOnly.id)).toBeNull();
		expect(await sortAtOf(operatorLast.id)).toBe("2026-11-19T12:00:00.000Z");
		expect(await sortAtOf(ahead.id)).toBe("2026-11-21T00:00:00.000Z");

		// Re-running is a no-op.
		const rerun = await pool.query<{ next: string | null }>(
			"select public.backfill_conversation_inbox_sort_at(null, 10000) as next",
		);
		expect(rerun.rows[0]?.next).not.toBeUndefined();
		expect(await sortAtOf(replied.id)).toBe("2026-11-18T08:00:00.000Z");
	});
});

// ── Two-tier keyset paging ──────────────────────────────────────────────────

const CAMPAIGN_ONLY_COUNT = 20_500;

type Expected = { readonly id: string; readonly tier: "main" | "unsorted" };

// A large campaign: 20.5k new contacts got a conversation and a campaign send
// (no sort key). Real conversations, one older contact the campaign also
// reached, and a reply sit in the main tier.
const seedFloodedWorkspace = async () => {
	const ws = await freshWorkspace();
	await pool.query("delete from public.conversations where id = $1", [
		ws.conversationId,
	]);
	const sentAt = "2026-11-20T12:00:00.000Z";
	await pool.query(
		`with contacts as (
		   insert into public.contacts (workspace_id, phone_e164, external_reference_id)
		   select $1, '+1555' || lpad(g::text, 9, '0'), 'flood-' || g
		     from generate_series(1, $3::int) as g
		   returning id
		 ),
		 conversations as (
		   insert into public.conversations (workspace_id, channel_id, contact_id, last_message_at)
		   select $1, $2, contacts.id, $4::timestamptz from contacts
		   returning id, contact_id
		 )
		 insert into public.messages
		   (workspace_id, conversation_id, channel_id, contact_id, direction, status,
		    client_message_id, author_label, send_mode, body)
		 select $1, conversations.id, $2, conversations.contact_id, 'outbound', 'accepted',
		        'campaign-recipient:' || gen_random_uuid(), 'Campaign', 'template', 'synthetic campaign'
		   from conversations`,
		[ws.workspaceId, ws.channelId, CAMPAIGN_ONLY_COUNT, sentAt],
	);
	const main: Array<{ id: string; sortAt: string }> = [];
	for (let index = 0; index < 30; index += 1) {
		const at = new Date(
			Date.parse("2026-11-20T11:00:00.000Z") - index * 60_000,
		).toISOString();
		const conversation = await insertConversation(ws, at);
		await insertMessage(ws, conversation, "inbound", at);
		main.push({ id: conversation.id, sortAt: at });
	}
	const reached = await insertConversation(ws, "2026-10-01T08:00:00.000Z");
	await insertMessage(ws, reached, "inbound", "2026-10-01T08:00:00.000Z");
	await insertMessage(ws, reached, "campaign", "2026-11-20T12:00:00.050Z");
	main.push({ id: reached.id, sortAt: "2026-10-01T08:00:00.000Z" });
	const replied = await insertConversation(ws, sentAt);
	await insertMessage(ws, replied, "campaign", "2026-11-20T12:00:00.050Z");
	await insertMessage(ws, replied, "inbound", "2026-11-20T12:30:00.000Z");
	main.push({ id: replied.id, sortAt: "2026-11-20T12:30:00.000Z" });
	main.sort((left, right) =>
		left.sortAt === right.sortAt
			? right.id.localeCompare(left.id)
			: right.sortAt.localeCompare(left.sortAt),
	);
	const unsorted = await pool.query<{ id: string }>(
		`select id from public.conversations
		  where workspace_id = $1 and inbox_sort_at is null
		  order by last_message_at desc, id desc`,
		[ws.workspaceId],
	);
	const expected: Expected[] = [
		...main.map((row) => ({ id: row.id, tier: "main" as const })),
		...unsorted.rows.map((row) => ({ id: row.id, tier: "unsorted" as const })),
	];
	return { ws, expected, main, reached, replied };
};

const pageAll = async (
	workspaceId: string,
	limit: number,
	filters: { labelIds?: string[] } = {},
) => {
	const pages: Array<{ ids: string[]; tiers: string[] }> = [];
	let cursor: InboxSortKeyCursor | null = null;
	for (let request = 0; request < 2_000; request += 1) {
		const page = await listInboxSortKeyPage(rest, workspaceId, {
			limit,
			cursor,
			labelIds: filters.labelIds ?? [],
			assigneeIds: [],
		});
		pages.push({ ids: page.rows.map((row) => row.id), tiers: page.tiers });
		cursor = page.nextCursor;
		if (cursor === null) break;
	}
	return pages;
};

describe("listInboxSortKeyPage over real PostgREST", () => {
	it("pages every conversation exactly once across both tiers with 20k+ campaign-only rows, with no empty pages", async () => {
		const { ws, expected } = await seedFloodedWorkspace();
		const pages = await pageAll(ws.workspaceId, 500);

		const listed = pages.flatMap((page) =>
			page.ids.map((id, index) => ({ id, tier: page.tiers[index] })),
		);
		expect(listed).toHaveLength(expected.length);
		expect(new Set(listed.map((row) => row.id)).size).toBe(expected.length);
		expect(listed).toEqual(expected);
		expect(pages.every((page) => page.ids.length > 0)).toBe(true);
		// The first page carries the real conversations, then the campaign
		// block in the same response.
		expect(pages[0]?.tiers.slice(0, 32).every((tier) => tier === "main")).toBe(
			true,
		);
	}, 120_000);

	it("hands over from the main tier to the unsorted tier inside a page", async () => {
		const ws = await freshWorkspace();
		await pool.query("delete from public.conversations where id = $1", [
			ws.conversationId,
		]);
		const real = await insertConversation(ws, "2026-11-20T09:00:00.000Z");
		await insertMessage(ws, real, "inbound", "2026-11-20T09:00:00.000Z");
		const campaign: string[] = [];
		for (let index = 0; index < 4; index += 1) {
			const conversation = await insertConversation(
				ws,
				`2026-11-20T10:0${index}:00.000Z`,
			);
			await insertMessage(
				ws,
				conversation,
				"campaign",
				`2026-11-20T10:0${index}:00.050Z`,
			);
			campaign.push(conversation.id);
		}
		const pages = await pageAll(ws.workspaceId, 3);
		expect(pages[0]?.tiers).toEqual(["main", "unsorted", "unsorted"]);
		expect(pages[0]?.ids[0]).toBe(real.id);
		expect(pages[0]?.ids.slice(1)).toEqual([campaign[3], campaign[2]]);
		const listed = pages.flatMap((page) => page.ids);
		expect(listed).toEqual([
			real.id,
			campaign[3],
			campaign[2],
			campaign[1],
			campaign[0],
		]);
		expect(pages.every((page) => page.ids.length > 0)).toBe(true);
	});

	it("pages a label view through list_filtered_conversation_ids_by_inbox_sort in the same order", async () => {
		const ws = await freshWorkspace();
		const label = await pool.query<{ id: string }>(
			"insert into public.conversation_labels (workspace_id, name) values ($1, 'synthetic-label') returning id",
			[ws.workspaceId],
		);
		const labelled: Expected[] = [];
		const link = (conversationId: string) =>
			pool.query(
				"insert into public.conversation_label_links (workspace_id, conversation_id, label_id) values ($1, $2, $3)",
				[ws.workspaceId, conversationId, label.rows[0].id],
			);
		const unsortedIds: string[] = [];
		for (let index = 0; index < 5; index += 1) {
			const at = `2026-11-20T10:0${index}:00.000Z`;
			const conversation = await insertConversation(ws, at);
			await insertMessage(
				ws,
				conversation,
				index % 2 === 0 ? "inbound" : "campaign",
				at,
			);
			await link(conversation.id);
			if (index % 2 === 0) {
				labelled.unshift({ id: conversation.id, tier: "main" });
			} else {
				unsortedIds.unshift(conversation.id);
			}
		}
		// Not labelled: must not appear.
		const other = await insertConversation(ws, "2026-11-20T11:00:00.000Z");
		await insertMessage(ws, other, "inbound", "2026-11-20T11:00:00.000Z");

		const pages = await pageAll(ws.workspaceId, 2, {
			labelIds: [label.rows[0].id],
		});
		const listed = pages.flatMap((page) =>
			page.ids.map((id, index) => ({ id, tier: page.tiers[index] })),
		);
		expect(listed).toEqual([
			...labelled,
			...unsortedIds.map((id) => ({ id, tier: "unsorted" })),
		]);
	});
});

describe("listConversationsKeyset with and without INBOX_SORT_KEY", () => {
	const seedSmallInbox = async () => {
		const ws = await freshWorkspace();
		await pool.query("delete from public.conversations where id = $1", [
			ws.conversationId,
		]);
		const real = await insertConversation(ws, "2026-11-20T09:00:00.000Z");
		await insertMessage(ws, real, "inbound", "2026-11-20T09:00:00.000Z");
		// Old worker: dispatch advanced last_message_at to the send time.
		const reached = await insertConversation(ws, "2026-11-20T12:00:00.000Z");
		await insertMessage(ws, reached, "inbound", "2026-11-01T08:00:00.000Z");
		await insertMessage(ws, reached, "campaign", "2026-11-20T12:00:00.050Z");
		const campaignOnly = await insertConversation(
			ws,
			"2026-11-20T12:00:00.000Z",
		);
		await insertMessage(
			ws,
			campaignOnly,
			"campaign",
			"2026-11-20T12:00:00.050Z",
		);
		return { ws, real, reached, campaignOnly };
	};

	it("flag off: orders by last_message_at exactly as before and sends no inboxSortAt", async () => {
		const { ws, real, reached, campaignOnly } = await seedSmallInbox();
		const page = await listConversationsKeyset(rest, ws.workspaceId, {
			limit: 10,
		});
		const lastTwo = [reached.id, campaignOnly.id].sort().reverse();
		expect(page.conversations.map((item) => item.id)).toEqual([
			...lastTwo,
			real.id,
		]);
		expect(
			page.conversations.every((item) => item.inboxSortAt === undefined),
		).toBe(true);
		expect(page.nextCursor).toBeNull();
	});

	it("flag on: campaign sends no longer lift conversations; campaign-only rows come last", async () => {
		vi.stubEnv("INBOX_SORT_KEY", "inbox_sort_at");
		const { ws, real, reached, campaignOnly } = await seedSmallInbox();
		const page = await listConversationsKeyset(rest, ws.workspaceId, {
			limit: 10,
		});
		expect(page.conversations.map((item) => item.id)).toEqual([
			real.id,
			reached.id,
			campaignOnly.id,
		]);
		expect(page.conversations.map((item) => item.inboxSortAt ?? null)).toEqual([
			expect.stringMatching(/^2026-11-20T09:00:00/),
			expect.stringMatching(/^2026-11-01T08:00:00/),
			null,
		]);
		// lastMessageAt stays the true last-message time for display.
		expect(
			page.conversations.find((item) => item.id === reached.id)?.lastMessageAt,
		).toMatch(/^2026-11-20T12:00:00/);

		const ssr = await listConversationsFromSupabase(
			rest,
			2,
			0,
			ws.workspaceId,
			{
				inboxSortOrder: true,
			},
		);
		expect(ssr.map((item) => item.id)).toEqual([real.id, reached.id]);
	});
});
