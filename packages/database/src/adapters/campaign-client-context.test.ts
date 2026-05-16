import type { Conversation } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "../../types";
import { fetchClientContextsForConversationRows } from "./campaign-client-context";

type FakeRow = Record<string, unknown>;
type FakeDb = {
	campaign_recipients: FakeRow[];
	campaign_recipient_client_contexts: FakeRow[];
};

const createFakeAdmin = (seed: Partial<FakeDb>) => {
	const db: FakeDb = {
		campaign_recipients: [],
		campaign_recipient_client_contexts: [],
		...seed,
	};
	const calls: Array<{
		readonly table: keyof FakeDb;
		readonly filters: readonly {
			readonly column: string;
			readonly value: unknown;
		}[];
	}> = [];

	class Query {
		private filters: Array<{
			readonly column: string;
			readonly value: unknown;
		}> = [];

		constructor(private readonly table: keyof FakeDb) {}

		select(_clause = "*") {
			return this;
		}

		eq(column: string, value: unknown) {
			this.filters.push({ column, value });
			return this;
		}

		in(column: string, values: readonly unknown[]) {
			this.filters.push({ column: `__in:${column}`, value: [...values] });
			return this;
		}

		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(resolve: (value: { data: FakeRow[]; error: null }) => unknown) {
			calls.push({ table: this.table, filters: [...this.filters] });
			return Promise.resolve({ data: this.rows(), error: null }).then(resolve);
		}

		private rows() {
			return db[this.table].filter((row) =>
				this.filters.every((filter) => {
					if (filter.column.startsWith("__in:")) {
						const column = filter.column.slice("__in:".length);
						return (filter.value as readonly unknown[]).includes(row[column]);
					}
					return row[filter.column] === filter.value;
				}),
			);
		}
	}

	return {
		admin: {
			from(table: keyof FakeDb) {
				if (!(table in db)) {
					throw new Error(`missing fake table: ${String(table)}`);
				}
				return new Query(table);
			},
		} as unknown as SupabaseClient<Database>,
		calls,
	};
};

const conversationRow = (overrides: FakeRow = {}) =>
	({
		id: "conv-1",
		workspace_id: "ws-1",
		contact_id: "contact-1",
		campaign_id: "campaign-1",
		...overrides,
	}) as never;

describe("campaign recipient client context hydration", () => {
	it("hydrates Travio campaign context by workspace, campaign, and contact", async () => {
		const { admin, calls } = createFakeAdmin({
			campaign_recipients: [
				{
					id: "recipient-1",
					workspace_id: "ws-1",
					campaign_id: "campaign-1",
					contact_id: "contact-1",
				},
				{
					id: "recipient-other-workspace",
					workspace_id: "ws-2",
					campaign_id: "campaign-1",
					contact_id: "contact-1",
				},
			],
			campaign_recipient_client_contexts: [
				{
					id: "context-1",
					workspace_id: "ws-1",
					campaign_id: "campaign-1",
					campaign_recipient_id: "recipient-1",
					contact_id: "contact-1",
					provider: "travio",
					travio_pratica_id: "1066600",
					travio_pratica_ids: ["1066500"],
					source_import_id: "import-1",
					snapshot_at: "2026-05-16T09:00:00.000Z",
				},
				{
					id: "context-other-workspace",
					workspace_id: "ws-2",
					campaign_id: "campaign-1",
					campaign_recipient_id: "recipient-other-workspace",
					contact_id: "contact-1",
					provider: "travio",
					travio_pratica_id: "9999999",
					travio_pratica_ids: [],
					snapshot_at: "2026-05-16T09:00:00.000Z",
				},
			],
		});

		const contexts = await fetchClientContextsForConversationRows(
			admin,
			"ws-1",
			[conversationRow()],
		);

		const context = contexts.get("conv-1") as Conversation["clientContext"];
		expect(context).toMatchObject({
			campaignId: "campaign-1",
			campaignRecipientId: "recipient-1",
			contactId: "contact-1",
			provider: "travio",
			source: "identity_resolution",
			snapshotAt: "2026-05-16T09:00:00.000Z",
			practices: [
				{
					travioPraticaId: "1066600",
					travioUrl: "https://new.travio.it/pratiche/detail/1066600",
				},
				{
					travioPraticaId: "1066500",
					travioUrl: "https://new.travio.it/pratiche/detail/1066500",
				},
			],
		});
		expect(calls).toContainEqual({
			table: "campaign_recipients",
			filters: expect.arrayContaining([
				{ column: "workspace_id", value: "ws-1" },
			]),
		});
		expect(calls).toContainEqual({
			table: "campaign_recipient_client_contexts",
			filters: expect.arrayContaining([
				{ column: "workspace_id", value: "ws-1" },
			]),
		});
	});

	it("does not hydrate context when the conversation has no campaign id", async () => {
		const { admin, calls } = createFakeAdmin({
			campaign_recipients: [
				{
					id: "recipient-1",
					workspace_id: "ws-1",
					campaign_id: "campaign-1",
					contact_id: "contact-1",
				},
			],
		});

		const contexts = await fetchClientContextsForConversationRows(
			admin,
			"ws-1",
			[conversationRow({ campaign_id: null })],
		);

		expect(contexts.size).toBe(0);
		expect(calls).toEqual([]);
	});

	it("drops malformed practice ids but keeps valid historical ids from the identity list", async () => {
		const { admin } = createFakeAdmin({
			campaign_recipients: [
				{
					id: "recipient-2",
					workspace_id: "ws-1",
					campaign_id: "campaign-2",
					contact_id: "contact-2",
				},
			],
			campaign_recipient_client_contexts: [
				{
					id: "context-2",
					workspace_id: "ws-1",
					campaign_id: "campaign-2",
					campaign_recipient_id: "recipient-2",
					contact_id: "contact-2",
					provider: "travio",
					travio_pratica_id: "abc-123-not-numeric",
					travio_pratica_ids: ["1066501", "not-valid"],
					snapshot_at: "",
				},
			],
		});

		const contexts = await fetchClientContextsForConversationRows(
			admin,
			"ws-1",
			[
				conversationRow({
					id: "conv-2",
					contact_id: "contact-2",
					campaign_id: "campaign-2",
				}),
			],
		);

		const context = contexts.get("conv-2");
		expect(context?.practices).toEqual([
			{
				travioPraticaId: "1066501",
				travioUrl: "https://new.travio.it/pratiche/detail/1066501",
			},
		]);
		const year = new Date(context?.snapshotAt ?? "").getUTCFullYear();
		expect(year).toBeGreaterThanOrEqual(2000);
	});

	it("skips context rows whose campaign/contact do not match the recipient", async () => {
		const { admin } = createFakeAdmin({
			campaign_recipients: [
				{
					id: "recipient-4",
					workspace_id: "ws-1",
					campaign_id: "campaign-4",
					contact_id: "contact-4",
				},
			],
			campaign_recipient_client_contexts: [
				{
					id: "context-4",
					workspace_id: "ws-1",
					campaign_id: "campaign-other",
					campaign_recipient_id: "recipient-4",
					contact_id: "contact-other",
					provider: "travio",
					travio_pratica_id: "1066604",
					travio_pratica_ids: [],
					snapshot_at: "2026-05-16T09:00:00.000Z",
				},
			],
		});

		const contexts = await fetchClientContextsForConversationRows(
			admin,
			"ws-1",
			[
				conversationRow({
					id: "conv-4",
					contact_id: "contact-4",
					campaign_id: "campaign-4",
				}),
			],
		);

		expect(contexts.size).toBe(0);
	});

	it("skips non-Travio providers entirely", async () => {
		const { admin } = createFakeAdmin({
			campaign_recipients: [
				{
					id: "recipient-3",
					workspace_id: "ws-1",
					campaign_id: "campaign-3",
					contact_id: "contact-3",
				},
			],
			campaign_recipient_client_contexts: [
				{
					id: "context-3",
					workspace_id: "ws-1",
					campaign_id: "campaign-3",
					campaign_recipient_id: "recipient-3",
					contact_id: "contact-3",
					provider: "unknown_provider",
					travio_pratica_ids: [],
					snapshot_at: "2026-05-16T09:00:00.000Z",
				},
			],
		});

		const contexts = await fetchClientContextsForConversationRows(
			admin,
			"ws-1",
			[
				conversationRow({
					id: "conv-3",
					contact_id: "contact-3",
					campaign_id: "campaign-3",
				}),
			],
		);

		expect(contexts.size).toBe(0);
	});
});
