import { describe, expect, it } from "vitest";
import {
	createRequestScope,
	runInRequestScope,
	snapshotRequestScope,
} from "../request-scope";
import {
	createFakePostgrestBuilder,
	type FakePostgrestBuilderOptions,
} from "./__tests__/support/fake-postgrest-builder";
import {
	getConversationByIdFromSupabase,
	getInboxSummaryFromSupabase,
	listConversationEnvelopesByIdsFromSupabase,
} from "./conversations";

// The inbox envelope refresh (`?ids=…&envelopeOnly=1`) and the inbox summary
// against an in-memory PostgREST that applies max_rows=1000 like the real
// server. Synthetic ids only.

type Row = Record<string, unknown>;

const WS = "ws-envelope";
const OTHER_WS = "ws-other";
const CHANNEL = "channel-envelope";
const minute = (n: number) =>
	new Date(Date.UTC(2026, 10, 20, 9, 0, 0) + n * 60_000).toISOString();

const conversationRow = (index: number, overrides: Row = {}): Row => ({
	id: `conv-${index}`,
	workspace_id: WS,
	channel_id: CHANNEL,
	contact_id: `contact-${index}`,
	subject: "",
	queue: "general",
	status: "open",
	assignee_user_id: null,
	unread_count: 0,
	tags: [],
	service_window_state: "open",
	service_window_closes_at: null,
	last_message_at: minute(index),
	archived_at: null,
	metadata: {},
	created_at: minute(0),
	...overrides,
});

const contactRow = (index: number, workspaceId = WS): Row => ({
	id: `contact-${index}`,
	workspace_id: workspaceId,
	phone_e164: `+1555000${String(index).padStart(4, "0")}`,
	name: `Contact ${index}`,
	email: null,
	locale: "en",
	subscriber_status: "subscribed",
	created_at: minute(0),
	updated_at: minute(0),
});

const messageRow = (
	conversationIndex: number,
	n: number,
	overrides: Row = {},
): Row => ({
	id: `msg-${conversationIndex}-${String(n).padStart(5, "0")}`,
	workspace_id: WS,
	conversation_id: `conv-${conversationIndex}`,
	channel_id: CHANNEL,
	contact_id: `contact-${conversationIndex}`,
	direction: n % 2 === 0 ? "inbound" : "outbound",
	status: "delivered",
	send_mode: "freeform",
	author_label: "Customer",
	body: `message ${n}`,
	created_at: new Date(Date.UTC(2026, 10, 1) + n * 1000).toISOString(),
	updated_at: new Date(Date.UTC(2026, 10, 1) + n * 1000).toISOString(),
	provider_message_id: null,
	template_name: null,
	error_code: null,
	client_message_id: null,
	payload: {},
	...overrides,
});

const seed = (
	options: {
		readonly messagesInConversation1?: number;
		readonly builder?: FakePostgrestBuilderOptions;
	} = {},
) => {
	const conversations = [1, 2, 3, 4, 5].map((index) =>
		conversationRow(index, index === 2 ? { unread_count: 3 } : {}),
	);
	const messages: Row[] = [];
	for (const index of [1, 2, 3, 4, 5]) {
		const count = index === 1 ? (options.messagesInConversation1 ?? 4) : 2;
		for (let n = 0; n < count; n += 1) {
			messages.push(messageRow(index, n));
		}
	}
	return createFakePostgrestBuilder(
		{
			workspaces: [{ id: WS }],
			channels: [
				{
					id: CHANNEL,
					workspace_id: WS,
					provider: "meta_whatsapp_cloud",
					display_name: "Main line",
				},
			],
			contacts: [1, 2, 3, 4, 5].map((index) => contactRow(index)),
			conversations: [
				...conversations,
				conversationRow(9, {
					workspace_id: OTHER_WS,
					contact_id: "contact-9",
				}),
			],
			messages,
			templates: [
				{
					id: "template-1",
					workspace_id: WS,
					name: "welcome",
					locale: "en",
					status: "approved",
					category: "utility",
					components: [],
					variables: [],
					updated_at: minute(0),
				},
			],
			campaigns: [{ id: "campaign-1", workspace_id: WS, name: "Spring" }],
		},
		options.builder,
	);
};

const measure = async <T>(run: () => Promise<T>) => {
	const scope = createRequestScope("envelope-test");
	const result = await runInRequestScope(scope, run);
	const { supabaseCalls, supabaseWaves } = snapshotRequestScope(scope);
	return { result, calls: supabaseCalls, waves: supabaseWaves };
};

const IDS = ["conv-1", "conv-2", "conv-3", "conv-4", "conv-5"];

describe("listConversationEnvelopesByIdsFromSupabase", () => {
	it("loads all ids with one conversations read and one batch hydration", async () => {
		const fake = seed();
		const envelope = await measure(() =>
			listConversationEnvelopesByIdsFromSupabase(fake.admin, WS, IDS),
		);
		const envelopeCalls = [...fake.calls];

		expect(envelope.result.map((conversation) => conversation.id)).toEqual(IDS);
		const conversationReads = envelopeCalls.filter(
			(call) => call.table === "conversations",
		);
		expect(conversationReads).toHaveLength(1);
		expect(conversationReads[0]?.filters).toEqual([
			`workspace_id eq ${WS}`,
			"id in 5",
		]);
		// One read per stage for all ids (the per-id preview fan-out stays).
		expect(
			envelopeCalls.filter((call) => call.table === "templates"),
		).toHaveLength(1);
		expect(
			envelopeCalls.filter((call) => call.table === "contacts"),
		).toHaveLength(1);
		// No full-thread read: every messages select is bounded.
		for (const call of envelopeCalls.filter(
			(candidate) => candidate.table === "messages",
		)) {
			expect(call.limit).not.toBeNull();
		}

		// The previous path: one full hydrateConversationRow per id.
		const before = seed();
		const perId = await measure(() =>
			Promise.all(
				IDS.map((id) => getConversationByIdFromSupabase(before.admin, id, WS)),
			),
		);
		// 14 reads per id (+ the request-memoised templates read) …
		expect(perId.calls).toBe(71);
		// … including 5 unbounded full-thread selects with payload.
		expect(
			before.calls.filter(
				(call) => call.table === "messages" && call.limit === null,
			),
		).toHaveLength(5);
		// 13 reads shared by all ids (conversations, contacts + tags, templates,
		// referrals, assignees, attributions, labels, reviews, drafts, flags,
		// channels, reply triage) + the 5 one-row previews; no travel-context or
		// contact-field reads.
		expect(envelope.calls).toBe(18);
		expect(envelope.waves).toBeLessThanOrEqual(perId.waves);
	});

	it("returns the newest message of a thread longer than max_rows=1000", async () => {
		const fake = seed({ messagesInConversation1: 1_500 });

		const [conversation] = await listConversationEnvelopesByIdsFromSupabase(
			fake.admin,
			WS,
			["conv-1"],
		);

		expect(conversation?.messages.map((message) => message.id)).toEqual([
			"msg-1-01499",
		]);
		expect(conversation?.messages[0]?.body).toBe("message 1499");

		// What the old envelope kept: the last row of an ascending full-thread
		// select, which PostgREST cuts at 1000 rows.
		const old = await getConversationByIdFromSupabase(
			seed({ messagesInConversation1: 1_500 }).admin,
			"conv-1",
			WS,
		);
		expect(old?.messages.slice(-1)[0]?.id).toBe("msg-1-00999");
	});

	it("clears markReadId once, alongside the read, and only for an id in the request", async () => {
		const fake = seed();

		const { result: conversations } = await measure(() =>
			listConversationEnvelopesByIdsFromSupabase(
				fake.admin,
				WS,
				["conv-2", "conv-3"],
				{ markReadId: "conv-2" },
			),
		);

		expect(
			conversations.map(({ id, unreadCount }) => ({ id, unreadCount })),
		).toEqual([
			{ id: "conv-2", unreadCount: 0 },
			{ id: "conv-3", unreadCount: 0 },
		]);
		const updates = fake.calls.filter((call) => call.op === "update");
		expect(updates).toHaveLength(1);
		expect(updates[0]?.filters).toEqual([
			"id eq conv-2",
			`workspace_id eq ${WS}`,
		]);
		// Same wave as the read: no extra round trip for marking read.
		const withoutMarkRead = await measure(() =>
			listConversationEnvelopesByIdsFromSupabase(seed().admin, WS, [
				"conv-2",
				"conv-3",
			]),
		);
		const withMarkRead = await measure(() =>
			listConversationEnvelopesByIdsFromSupabase(
				seed().admin,
				WS,
				["conv-2", "conv-3"],
				{ markReadId: "conv-2" },
			),
		);
		expect(withMarkRead.waves).toBe(withoutMarkRead.waves);
		expect(withMarkRead.calls).toBe(withoutMarkRead.calls + 1);

		// A read that lands before the write still returns the cleared count.
		const slowWrite = seed({
			builder: {
				extraLatencyMs: (_table, op) => (op === "update" ? 10 : undefined),
			},
		});
		const [early] = await listConversationEnvelopesByIdsFromSupabase(
			slowWrite.admin,
			WS,
			["conv-2"],
			{ markReadId: "conv-2" },
		);
		expect(slowWrite.calls[0]).toMatchObject({
			table: "conversations",
			op: "select",
		});
		expect(early?.unreadCount).toBe(0);
		expect(
			slowWrite.tables.conversations?.find((row) => row.id === "conv-2")
				?.unread_count,
		).toBe(0);
		expect(
			fake.tables.conversations?.find((row) => row.id === "conv-2")
				?.unread_count,
		).toBe(0);

		const notRequested = seed();
		await listConversationEnvelopesByIdsFromSupabase(
			notRequested.admin,
			WS,
			["conv-3"],
			{ markReadId: "conv-2" },
		);
		expect(notRequested.calls.some((call) => call.op === "update")).toBe(false);
		expect(
			notRequested.tables.conversations?.find((row) => row.id === "conv-2")
				?.unread_count,
		).toBe(3);
	});

	it("skips ids of other workspaces and unknown ids, keeping the request order", async () => {
		const fake = seed();

		const conversations = await listConversationEnvelopesByIdsFromSupabase(
			fake.admin,
			WS,
			["conv-4", "conv-9", "conv-missing", "conv-1", "conv-4"],
		);

		expect(conversations.map((conversation) => conversation.id)).toEqual([
			"conv-4",
			"conv-1",
		]);
		expect(
			await listConversationEnvelopesByIdsFromSupabase(fake.admin, WS, [
				"conv-9",
			]),
		).toEqual([]);
	});

	it("returns list-shaped rows: no detail-only context, real campaign names", async () => {
		const fake = seed();
		const row = fake.tables.conversations?.find(
			(conversation) => conversation.id === "conv-3",
		);
		if (row) {
			row.campaign_id = "campaign-1";
		}

		const [conversation] = await listConversationEnvelopesByIdsFromSupabase(
			fake.admin,
			WS,
			["conv-3"],
		);

		expect(conversation).toBeDefined();
		expect(conversation).not.toHaveProperty("clientContext");
		expect(conversation).not.toHaveProperty("contactContextRows");
		expect(conversation?.contact.id).toBe("contact-3");
		expect(conversation?.channel).toMatchObject({
			id: CHANNEL,
			provider: "meta_whatsapp_cloud",
		});
		expect(conversation?.messages.map((message) => message.id)).toEqual([
			"msg-3-00001",
		]);
		// The list's campaign summary (the per-id hydration said "Campaign").
		expect(conversation?.campaign).toEqual({
			id: "campaign-1",
			name: "Spring",
		});
		// Detail-only reads never run on the envelope path.
		const tables = new Set(fake.calls.map((call) => call.table));
		expect(tables.has("contact_travel_context_snapshots")).toBe(false);
		expect(tables.has("contact_field_definitions")).toBe(false);
	});
});

describe("getInboxSummaryFromSupabase", () => {
	const NOW = Date.now();
	const at = (offsetMinutes: number) =>
		new Date(NOW + offsetMinutes * 60_000).toISOString();

	const seedSummary = () => {
		const conversations: Row[] = [
			// open, window open by closes_at
			conversationRow(1, { service_window_closes_at: at(60) }),
			// open, no closes_at, stored state open
			conversationRow(2, { unread_count: 4 }),
			// window closed by closes_at: needs a template (neither open nor pending)
			conversationRow(3, {
				service_window_closes_at: at(-60),
				service_window_state: "template_only",
				unread_count: 1,
			}),
			// pending (waiting) with an open window
			conversationRow(4, { status: "waiting", unread_count: 2 }),
			// waiting but window closed: needs a template
			conversationRow(5, {
				status: "waiting",
				service_window_state: "template_only",
			}),
			conversationRow(6, { status: "resolved" }),
			conversationRow(7, { status: "archived" }),
			// archived_at set: not listed, not counted
			conversationRow(8, { archived_at: at(-10), unread_count: 50 }),
			// website widget, lapsed window: still open (never needs a template)
			conversationRow(10, {
				channel_id: "channel-widget",
				service_window_closes_at: at(-60),
			}),
			// another workspace: never counted
			conversationRow(20, { workspace_id: OTHER_WS, unread_count: 99 }),
			conversationRow(21, { workspace_id: OTHER_WS, status: "waiting" }),
		];
		return createFakePostgrestBuilder({
			channels: [
				{ id: CHANNEL, workspace_id: WS, provider: "meta_whatsapp_cloud" },
				{ id: "channel-widget", workspace_id: WS, provider: "website_widget" },
				{
					id: "channel-other-widget",
					workspace_id: OTHER_WS,
					provider: "website_widget",
				},
			],
			conversations,
			contacts: [
				contactRow(1),
				contactRow(2),
				contactRow(3),
				contactRow(30, OTHER_WS),
				contactRow(31, OTHER_WS),
				contactRow(32, OTHER_WS),
			],
			templates: [
				{ id: "t-1", workspace_id: WS },
				{ id: "t-2", workspace_id: OTHER_WS },
				{ id: "t-3", workspace_id: OTHER_WS },
			],
			campaigns: [
				{ id: "c-1", workspace_id: WS, status: "running" },
				{ id: "c-2", workspace_id: WS, status: "draft" },
				{ id: "c-3", workspace_id: OTHER_WS, status: "running" },
				{ id: "c-4", workspace_id: OTHER_WS, status: "running" },
			],
		});
	};

	it("counts only the workspace's own rows, with head counts and no hydration", async () => {
		const fake = seedSummary();

		const { result, calls, waves } = await measure(() =>
			getInboxSummaryFromSupabase(fake.admin, WS),
		);

		expect(result).toEqual({
			totalConversations: 8,
			openConversations: 3,
			pendingConversations: 1,
			templateOnlyConversations: 2,
			resolvedConversations: 2,
			unreadMessages: 7,
			contactCount: 3,
			templateCount: 1,
			activeCampaignCount: 1,
		});
		for (const call of fake.calls) {
			expect(call.filters).toContain(`workspace_id eq ${WS}`);
		}
		for (const table of ["contacts", "templates", "campaigns"]) {
			const tableCalls = fake.callsTo(table);
			expect(tableCalls).toHaveLength(1);
			expect(tableCalls[0]).toMatchObject({ head: true, count: "exact" });
		}
		expect(
			fake.callsTo("conversations").filter((call) => !call.head),
		).toHaveLength(1);
		expect(fake.callsTo("messages")).toHaveLength(0);
		// 5 conversation head counts + 1 unread page + the widget-channel
		// lookup + 3 head counts; the open/pending counts wait for the lookup.
		expect(calls).toBe(10);
		expect(waves).toBe(2);
	});

	it("sums unread counts past one max_rows page", async () => {
		const conversations = Array.from({ length: 2_345 }, (_, index) =>
			conversationRow(100 + index, { unread_count: 2 }),
		);
		const fake = createFakePostgrestBuilder({ conversations });

		const summary = await getInboxSummaryFromSupabase(fake.admin, WS);

		expect(summary.unreadMessages).toBe(4_690);
		expect(summary.totalConversations).toBe(2_345);
		expect(
			fake.callsTo("conversations").filter((call) => !call.head),
		).toHaveLength(3);
	});
});
