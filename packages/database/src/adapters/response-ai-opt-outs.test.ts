import { describe, expect, it } from "vitest";
import { persistResponseAiOptOutInSupabase } from "./response-ai-opt-outs";

type Row = Record<string, unknown>;

type FakeDb = {
	contacts: Row[];
	consent_events: Row[];
	conversations: Row[];
};

const createBaseDb = (): FakeDb => ({
	contacts: [
		{
			id: "contact-1",
			workspace_id: "ws-1",
			subscriber_status: "subscribed",
			consent_state: "opted_in",
			updated_at: "2026-01-01T00:00:00.000Z",
		},
	],
	consent_events: [],
	conversations: [
		{
			id: "conversation-1",
			workspace_id: "ws-1",
			contact_id: "contact-1",
			archived_at: null,
			needs_human: false,
		},
	],
});

const createFakeAdmin = (db: FakeDb) => {
	class Query {
		private filters: Array<(row: Row) => boolean> = [];
		private pendingInsert: Row | null = null;
		private pendingUpdate: Row | null = null;

		constructor(private readonly table: keyof FakeDb) {}

		select(_columns = "*") {
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push((row) => row[column] === value);
			return this;
		}

		is(column: string, value: unknown) {
			this.filters.push((row) => {
				if (value === null) return row[column] == null;
				return row[column] === value;
			});
			return this;
		}

		insert(row: Row) {
			this.pendingInsert = row;
			return this;
		}

		update(patch: Row) {
			this.pendingUpdate = patch;
			return this;
		}

		maybeSingle() {
			return Promise.resolve({ data: this.rows()[0] ?? null, error: null });
		}

		single() {
			const rows = this.rows();
			return Promise.resolve({ data: rows[0] ?? null, error: null });
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builder intentionally supports awaitable chains.
		then<TResult1 = { data: Row[]; error: null }, TResult2 = never>(
			onfulfilled?:
				| ((value: {
						data: Row[];
						error: null;
				  }) => TResult1 | PromiseLike<TResult1>)
				| null,
			onrejected?:
				| ((reason: unknown) => TResult2 | PromiseLike<TResult2>)
				| null,
		): Promise<TResult1 | TResult2> {
			return Promise.resolve({ data: this.rows(), error: null }).then(
				onfulfilled,
				onrejected,
			);
		}

		private rows(): Row[] {
			if (this.pendingInsert) {
				const inserted = {
					id: `${String(this.table)}-${db[this.table].length + 1}`,
					created_at: "2026-01-01T00:00:00.000Z",
					...this.pendingInsert,
				};
				db[this.table].push(inserted);
				this.pendingInsert = null;
				return [inserted];
			}
			const matching = db[this.table].filter((row) =>
				this.filters.every((filter) => filter(row)),
			);
			if (this.pendingUpdate) {
				for (const row of matching) Object.assign(row, this.pendingUpdate);
				this.pendingUpdate = null;
			}
			return matching;
		}
	}

	return {
		from(table: keyof FakeDb) {
			return new Query(table);
		},
	};
};

describe("persistResponseAiOptOutInSupabase", () => {
	it("persists a free-text opt-out consistently with legacy subscriber status", async () => {
		const db = createBaseDb();
		const result = await persistResponseAiOptOutInSupabase(
			createFakeAdmin(db) as never,
			{
				workspaceId: "ws-1",
				contactId: "contact-1",
				channelId: "channel-1",
				conversationId: "conversation-1",
				inboundMessageId: "inbound-1",
				providerMessageId: "wamid.inbound-1",
				reason: "futura_classifier_opt_out",
				rawText: "Non contattarmi",
			},
		);

		expect(result.persisted).toBe(true);
		expect(db.consent_events).toEqual([
			expect.objectContaining({
				workspace_id: "ws-1",
				contact_id: "contact-1",
				channel_id: "channel-1",
				event_type: "opted_out",
				source: "keyword",
				metadata: expect.objectContaining({
					inboundMessageId: "inbound-1",
					providerMessageId: "wamid.inbound-1",
					reason: "futura_classifier_opt_out",
					rawText: "Non contattarmi",
				}),
			}),
		]);
		expect(db.contacts[0]).toMatchObject({
			subscriber_status: "unsubscribed",
			consent_state: "opted_out",
		});
		expect(db.conversations[0]?.archived_at).toEqual(expect.any(String));
		expect(db.conversations[0]?.needs_human).toBe(true);
	});

	it("fails closed when the scoped contact update does not match a row", async () => {
		const db = createBaseDb();
		const admin = createFakeAdmin(db) as never;

		await expect(
			persistResponseAiOptOutInSupabase(admin, {
				workspaceId: "ws-1",
				contactId: "missing-contact",
				channelId: "channel-1",
				conversationId: "conversation-1",
				inboundMessageId: "inbound-1",
				reason: "agent_run_keyword_opt_out",
			}),
		).rejects.toThrow("no scoped contact matched");
	});

	it("is idempotent for the same inbound message", async () => {
		const db = createBaseDb();
		const admin = createFakeAdmin(db) as never;
		const input = {
			workspaceId: "ws-1",
			contactId: "contact-1",
			channelId: "channel-1",
			conversationId: "conversation-1",
			inboundMessageId: "inbound-1",
			reason: "agent_run_keyword_opt_out",
		};

		const first = await persistResponseAiOptOutInSupabase(admin, input);
		const second = await persistResponseAiOptOutInSupabase(admin, input);

		expect(first.persisted).toBe(true);
		expect(second.persisted).toBe(false);
		expect(db.consent_events).toHaveLength(1);
	});
});
