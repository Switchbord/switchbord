import { describe, expect, it } from "vitest";
import type { Database } from "../../types";
import {
	listConversationsFromSupabase,
	listConversationsKeyset,
} from "./conversations";

const makeTemplateQuery = () => ({
	select() {
		return this;
	},
	eq() {
		return this;
	},
	order() {
		return this;
	},
	range() {
		return this;
	},
	// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
	then(resolve: (value: { data: unknown[]; error: null }) => unknown) {
		return Promise.resolve({ data: [], error: null }).then(resolve);
	},
});

const createProjectionAdmin = () => {
	const rpcCalls: Array<{
		readonly name: string;
		readonly args: Record<string, unknown>;
	}> = [];
	const fromCalls: string[] = [];
	const recencyConversation = {
		id: "11111111-1111-4111-8111-111111111111",
		workspace_id: "ws-1",
		channel_id: "33333333-3333-4333-8333-333333333333",
		contact_id: "22222222-2222-4222-8222-222222222222",
		subject: "Inbox projection",
		queue: "general",
		status: "open",
		assignee_user_id: null,
		unread_count: 2,
		tags: [],
		service_window_state: "open",
		service_window_closes_at: "2026-07-09T15:00:00Z",
		last_message_at: "2026-07-08T15:00:00Z",
		metadata: {},
		created_at: "2026-07-08T14:00:00Z",
		updated_at: "2026-07-08T15:00:00Z",
		pinned_at: null,
		muted_until: null,
		closed_at: null,
		archived_at: null,
		campaign_id: null,
	};
	const projectionRows = [
		{
			sort_bucket: "recency",
			conversation_id: recencyConversation.id,
			conversation: recencyConversation,
			contact: {
				id: recencyConversation.contact_id,
				workspace_id: "ws-1",
				external_reference_id: null,
				phone_e164: "+15551234567",
				wa_id: "15551234567",
				name: "Projection Contact",
				email: null,
				locale: "en-US",
				subscriber_status: "subscribed",
				consent_state: "unknown",
				total_orders: 0,
				lifetime_value_cents: 0,
				last_inbound_at: null,
				last_outbound_at: null,
				created_at: "2026-07-08T14:00:00Z",
				updated_at: "2026-07-08T14:00:00Z",
				avatar_url: null,
				last_seen_at: null,
			},
			channel: {
				id: recencyConversation.channel_id,
				provider: "meta_whatsapp_cloud",
				display_name: "WhatsApp",
			},
			contact_tags: [
				{
					id: "66666666-6666-4666-8666-666666666666",
					label: "VIP",
					tone: "positive",
				},
			],
			latest_message: {
				id: "44444444-4444-4444-8444-444444444444",
				workspace_id: "ws-1",
				conversation_id: recencyConversation.id,
				channel_id: recencyConversation.channel_id,
				contact_id: recencyConversation.contact_id,
				provider_message_id: "wamid.projection",
				client_message_id: null,
				direction: "inbound",
				status: "delivered",
				send_mode: "freeform",
				author_label: "Customer",
				body: "Projection hello",
				template_name: null,
				payload: {},
				error_code: null,
				created_at: "2026-07-08T15:00:00Z",
				updated_at: "2026-07-08T15:00:00Z",
			},
			labels: [
				{
					id: "55555555-5555-4555-8555-555555555555",
					workspace_id: "ws-1",
					name: "Campaign",
					color: "#10b981",
					created_at: "2026-07-08T14:00:00Z",
				},
			],
			assignees: [],
			review: null,
			gb_agent_draft: null,
			attribution: null,
			campaign: null,
		},
	];

	const admin = {
		from(table: string) {
			fromCalls.push(table);
			if (table === "templates") return makeTemplateQuery();
			throw new Error(`unexpected table fanout: ${table}`);
		},
		rpc(name: string, args: Record<string, unknown>) {
			rpcCalls.push({ name, args });
			return Promise.resolve({ data: projectionRows, error: null });
		},
	};

	return {
		admin:
			admin as never as import("@supabase/supabase-js").SupabaseClient<Database>,
		fromCalls,
		rpcCalls,
	};
};

describe("BORD-915 inbox conversation projection", () => {
	it("uses the single projection RPC for first-page offset lists", async () => {
		const { admin, fromCalls, rpcCalls } = createProjectionAdmin();
		const conversations = await listConversationsFromSupabase(
			admin,
			200,
			0,
			"ws-1",
		);

		expect(rpcCalls).toHaveLength(1);
		expect(rpcCalls[0]?.name).toBe("list_inbox_conversation_projection");
		expect(rpcCalls[0]?.args).toMatchObject({
			p_workspace_id: "ws-1",
			p_limit: 200,
			p_cursor_last_message_at: null,
			p_cursor_id: null,
		});
		expect(fromCalls).toEqual(["templates"]);
		expect(conversations).toHaveLength(1);
		expect(conversations[0]?.messages[0]?.body).toBe("Projection hello");
		expect(conversations[0]?.contact.tags).toEqual([
			{
				id: "66666666-6666-4666-8666-666666666666",
				label: "VIP",
				tone: "positive",
			},
		]);
		expect(conversations[0]?.tags).toEqual([
			{
				id: "55555555-5555-4555-8555-555555555555",
				label: "Campaign",
				tone: "neutral",
			},
		]);
	});

	it("uses the same projection RPC for keyset pages and derives the cursor from recency rows", async () => {
		const { admin, rpcCalls } = createProjectionAdmin();
		const result = await listConversationsKeyset(admin, "ws-1", { limit: 1 });

		expect(rpcCalls).toHaveLength(1);
		expect(result.nextCursor).toEqual({
			id: "11111111-1111-4111-8111-111111111111",
			lastMessageAt: "2026-07-08T15:00:00Z",
		});
	});
});
