import { describe, expect, it } from "vitest";
import {
	getConversationByIdFromSupabase,
	markConversationReadInSupabase,
	startConversationForContactInSupabase,
} from "../conversations";

type Row = Record<string, unknown>;

type FakeDb = {
	contacts: Row[];
	contact_tag_links: Row[];
	channels: Row[];
	conversation_assignees: Row[];
	conversation_attributions: Row[];
	conversation_label_links: Row[];
	conversation_labels: Row[];
	conversations: Row[];
	message_drafts: Row[];
	messages: Row[];
	phone_number_routing: Row[];
	template_categories: Row[];
	templates: Row[];
	workspace_members: Row[];
	workspaces: Row[];
	contact_travel_context_snapshots: Row[];
};

const createFakeAdmin = (seed: Partial<FakeDb>) => {
	const db: FakeDb = {
		contacts: [],
		contact_tag_links: [],
		channels: [],
		conversation_assignees: [],
		conversation_attributions: [],
		conversation_label_links: [],
		conversation_labels: [],
		conversations: [],
		message_drafts: [],
		messages: [],
		phone_number_routing: [],
		template_categories: [],
		templates: [],
		workspace_members: [],
		workspaces: [{ id: "ws-1", metadata: { activeChannelId: "channel-1" } }],
		contact_travel_context_snapshots: [],
		...seed,
	};
	let nextConversationId = 1;

	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private orderBy: { column: string; ascending: boolean } | null = null;
		private rangeBounds: { start: number; end: number } | null = null;
		private limitCount: number | null = null;
		private selectClause = "*";

		constructor(private readonly table: keyof FakeDb) {}

		select(clause = "*") {
			this.selectClause = clause;
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		in(column: string, values: readonly unknown[]) {
			const valueSet = new Set(values);
			this.filters.push((row) => valueSet.has(row[column]));
			return this;
		}

		order(
			column: string,
			options: { ascending?: boolean; nullsFirst?: boolean } = {},
		) {
			this.orderBy = { column, ascending: options.ascending ?? true };
			return this;
		}

		range(start: number, end: number) {
			this.rangeBounds = { start, end };
			return this;
		}

		limit(count: number) {
			this.limitCount = count;
			return this;
		}

		insert(row: Row) {
			const inserted = {
				id: row.id ?? `conv-${nextConversationId++}`,
				...row,
			};
			db[this.table].push(inserted);
			return new WriteQuery(inserted);
		}

		update(patch: Row) {
			return new UpdateQuery(this.table, this.filters, patch);
		}

		maybeSingle() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		single() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(resolve: (value: { data: Row[]; error: null }) => unknown) {
			return Promise.resolve({ data: this.rows(), error: null }).then(resolve);
		}

		private rows() {
			let rows = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.orderBy) {
				const { column, ascending } = this.orderBy;
				rows = [...rows].sort((a, b) => {
					const left = String(a[column] ?? "");
					const right = String(b[column] ?? "");
					return ascending
						? left.localeCompare(right)
						: right.localeCompare(left);
				});
			}
			if (this.rangeBounds) {
				rows = rows.slice(this.rangeBounds.start, this.rangeBounds.end + 1);
			}
			if (this.limitCount !== null) {
				rows = rows.slice(0, this.limitCount);
			}
			void this.selectClause;
			return rows;
		}
	}

	class WriteQuery {
		constructor(private readonly row: Row) {}
		select() {
			return this;
		}
		single() {
			return Promise.resolve({ data: this.row, error: null });
		}
	}

	class UpdateQuery {
		private selectClause = "*";

		constructor(
			private readonly table: keyof FakeDb,
			private readonly filters: Array<(row: Row) => boolean>,
			private readonly patch: Row,
		) {}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		select(clause = "*") {
			this.selectClause = clause;
			return this;
		}

		maybeSingle() {
			const row = db[this.table].find((candidate) =>
				this.filters.every((filter) => filter(candidate)),
			);
			if (row) {
				Object.assign(row, this.patch);
			}
			void this.selectClause;
			return Promise.resolve({ data: row ?? null, error: null });
		}

		single() {
			return this.maybeSingle();
		}
	}

	return {
		db,
		admin: {
			from(table: keyof FakeDb) {
				if (!(table in db)) {
					throw new Error(`missing fake table: ${String(table)}`);
				}
				return new Query(table);
			},
		},
	};
};

const contact = {
	id: "contact-1",
	workspace_id: "ws-1",
	external_reference_id: null,
	phone_e164: "+15551234567",
	name: "Ava Chen",
	email: null,
	locale: "en",
	subscriber_status: "subscribed",
	wa_id: null,
	total_orders: 0,
	lifetime_value_cents: 0,
	last_inbound_at: null,
	last_outbound_at: null,
	created_at: "2026-04-27T10:00:00.000Z",
	updated_at: "2026-04-27T10:00:00.000Z",
};

const channel = {
	id: "channel-1",
	workspace_id: "ws-1",
	created_at: "2026-04-27T10:00:00.000Z",
};

describe("startConversationForContactInSupabase", () => {
	it("hydrates additive assignees when marking read and directly loading a conversation", async () => {
		const { admin } = createFakeAdmin({
			contacts: [contact],
			channels: [{ ...channel, is_active: true }],
			workspace_members: [
				{
					workspace_id: "ws-1",
					user_id: "operator-1",
					role: "agent",
					first_name: "Nadia",
					last_name: "Patel",
					avatar_url: null,
				},
			],
			conversation_assignees: [
				{
					workspace_id: "ws-1",
					conversation_id: "conv-existing",
					user_id: "operator-1",
				},
			],
			conversations: [
				{
					id: "conv-existing",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					subject: "",
					queue: "general",
					status: "open",
					assignee_user_id: null,
					unread_count: 5,
					tags: [],
					service_window_state: "open",
					service_window_closes_at: "2026-04-28T10:02:00.000Z",
					last_message_at: "2026-04-27T10:02:00.000Z",
					metadata: {},
					created_at: "2026-04-27T10:02:00.000Z",
				},
			],
		});

		const result = await markConversationReadInSupabase(
			admin as never,
			"conv-existing",
			"ws-1",
		);

		expect(result?.unreadCount).toBe(0);
		expect(result?.assignmentStatus).toBe("assigned");
		expect(result?.assignee).toMatchObject({
			id: "operator-1",
			name: "Nadia Patel",
		});
		expect(result?.assignees).toEqual([
			expect.objectContaining({ id: "operator-1", name: "Nadia Patel" }),
		]);

		const directResult = await getConversationByIdFromSupabase(
			admin as never,
			"conv-existing",
			"ws-1",
		);

		expect(directResult?.assignmentStatus).toBe("assigned");
		expect(directResult?.assignee).toMatchObject({
			id: "operator-1",
			name: "Nadia Patel",
		});
		expect(directResult?.assignees).toEqual([
			expect.objectContaining({ id: "operator-1", name: "Nadia Patel" }),
		]);
	});

	it("hydrates legacy assignee_user_id when directly loading a conversation", async () => {
		const { admin } = createFakeAdmin({
			contacts: [contact],
			channels: [{ ...channel, is_active: true }],
			workspace_members: [
				{
					workspace_id: "ws-1",
					user_id: "operator-legacy",
					role: "manager",
					first_name: "Leo",
					last_name: "Morgan",
					avatar_url: "https://example.test/avatar.png",
				},
			],
			conversations: [
				{
					id: "conv-legacy",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					subject: "",
					queue: "general",
					status: "open",
					assignee_user_id: "operator-legacy",
					unread_count: 2,
					tags: [],
					service_window_state: "open",
					service_window_closes_at: "2026-04-28T10:02:00.000Z",
					last_message_at: "2026-04-27T10:02:00.000Z",
					metadata: {},
					created_at: "2026-04-27T10:02:00.000Z",
				},
			],
		});

		const result = await getConversationByIdFromSupabase(
			admin as never,
			"conv-legacy",
			"ws-1",
		);

		expect(result?.assignmentStatus).toBe("assigned");
		expect(result?.assignee).toMatchObject({
			id: "operator-legacy",
			name: "Leo Morgan",
			avatar: "https://example.test/avatar.png",
			role: "manager",
		});
		expect(result?.assignees).toEqual([
			expect.objectContaining({ id: "operator-legacy", name: "Leo Morgan" }),
		]);
	});

	it("marks an existing workspace conversation read when requested", async () => {
		const { admin, db } = createFakeAdmin({
			contacts: [contact],
			channels: [{ ...channel, is_active: true }],
			conversations: [
				{
					id: "conv-existing",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					subject: "",
					queue: "general",
					status: "open",
					assignee_user_id: null,
					unread_count: 5,
					tags: [],
					service_window_state: "open",
					service_window_closes_at: "2026-04-28T10:02:00.000Z",
					last_message_at: "2026-04-27T10:02:00.000Z",
					metadata: {},
					created_at: "2026-04-27T10:02:00.000Z",
				},
			],
		});

		const result = await markConversationReadInSupabase(
			admin as never,
			"conv-existing",
			"ws-1",
		);

		expect(result?.unreadCount).toBe(0);
		expect(db.conversations[0].unread_count).toBe(0);
	});

	it("returns the existing workspace conversation for the selected contact", async () => {
		const { admin, db } = createFakeAdmin({
			contacts: [contact],
			channels: [{ ...channel, is_active: true }],
			conversations: [
				{
					id: "conv-existing",
					workspace_id: "ws-1",
					channel_id: "channel-1",
					contact_id: "contact-1",
					subject: "",
					queue: "general",
					status: "open",
					assignee_user_id: null,
					unread_count: 0,
					tags: [],
					service_window_state: "template_only",
					service_window_closes_at: null,
					last_message_at: "2026-04-27T10:02:00.000Z",
					metadata: {},
					created_at: "2026-04-27T10:02:00.000Z",
				},
			],
		});

		const result = await startConversationForContactInSupabase(
			admin as never,
			"ws-1",
			"contact-1",
		);

		expect(result.mode).toBe("existing");
		expect(result.conversation.id).toBe("conv-existing");
		expect(db.conversations).toHaveLength(1);
	});

	it("creates a template-only conversation when the contact has no thread yet", async () => {
		const { admin, db } = createFakeAdmin({
			contacts: [contact],
			channels: [{ ...channel, is_active: true }],
		});

		const result = await startConversationForContactInSupabase(
			admin as never,
			"ws-1",
			"contact-1",
		);

		expect(result.mode).toBe("created");
		expect(result.conversation.contact.id).toBe("contact-1");
		expect(result.conversation.serviceWindowState).toBe("template_only");
		expect(result.conversation.messages).toEqual([]);
		expect(db.conversations).toMatchObject([
			{
				workspace_id: "ws-1",
				channel_id: "channel-1",
				contact_id: "contact-1",
				status: "open",
				queue: "general",
				service_window_state: "template_only",
			},
		]);
	});

	it("rejects contacts outside the caller workspace", async () => {
		const { admin } = createFakeAdmin({
			contacts: [{ ...contact, workspace_id: "other-ws" }],
			channels: [{ ...channel, is_active: true }],
		});

		await expect(
			startConversationForContactInSupabase(
				admin as never,
				"ws-1",
				"contact-1",
			),
		).rejects.toThrow("contact_not_found");
	});
});
