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
					resort_name: "Futura Club Itaca Nausicaa",
					target_start_date: "2026-07-12",
					target_end_date: "2026-07-19",
					gross_price_cents: 428000,
					currency: "EUR",
					family: {
						adults: 2,
						childrenAges: [7, 11],
						ignoredDob: "2015-01-01",
					},
					last_reservations: [
						{
							travioPraticaId: "1066500",
							resortName: "Futura Club Baia",
							startDate: "2025-07-10",
							endDate: "2025-07-17",
							grossPriceCents: 390000,
							currency: "EUR",
						},
					],
					source: "csv_import",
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
					currency: "EUR",
					family: {},
					last_reservations: [],
					source: "csv_import",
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
			travioPraticaId: "1066600",
			travioUrl: "https://new.travio.it/pratiche/detail/1066600",
			resortName: "Futura Club Itaca Nausicaa",
			targetStartDate: "2026-07-12",
			targetEndDate: "2026-07-19",
			grossPriceCents: 428000,
			currency: "EUR",
			family: { adults: 2, childrenAges: [7, 11], childrenCount: 2 },
			source: "csv_import",
			sourceImportId: "import-1",
			snapshotAt: "2026-05-16T09:00:00.000Z",
		});
		expect(context?.lastReservations[0]).toMatchObject({
			travioPraticaId: "1066500",
			travioUrl: "https://new.travio.it/pratiche/detail/1066500",
			resortName: "Futura Club Baia",
		});
		expect(JSON.stringify(context)).not.toContain("ignoredDob");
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

	it("normalizes malformed input: lowercase currency, abusive children list, non-numeric pratica id, oversized adults, ignored kids_quantity alias", async () => {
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
					resort_name: "Resort 2",
					target_start_date: "2026-07-01",
					target_end_date: "2026-07-08",
					gross_price_cents: 100000,
					currency: "eur",
					family: {
						adults: 99999,
						kids_quantity: 3,
						childrenAges: Array.from({ length: 200 }, (_, i) => i),
					},
					last_reservations: [],
					source: "csv_import",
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
		expect(context).toBeDefined();
		// Bad travio_pratica_id is dropped and so is the derived URL
		expect(context?.travioPraticaId).toBeUndefined();
		expect(context?.travioUrl).toBeUndefined();
		// Currency normalized uppercase
		expect(context?.currency).toBe("EUR");
		// Adults clamped to 50
		expect(context?.family.adults).toBe(50);
		// kids_quantity alias respected; childrenAges clamped to 0–17 and capped at 20 entries
		expect(context?.family.childrenCount).toBe(3);
		expect(context?.family.childrenAges.length).toBeLessThanOrEqual(20);
		expect(
			context?.family.childrenAges.every((age) => age >= 0 && age <= 17),
		).toBe(true);
		// Empty snapshot_at falls back to a present-day ISO string (year >= 2000)
		const year = new Date(context?.snapshotAt ?? "").getUTCFullYear();
		expect(year).toBeGreaterThanOrEqual(2000);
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
					currency: "EUR",
					family: {},
					last_reservations: [],
					source: "csv_import",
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
