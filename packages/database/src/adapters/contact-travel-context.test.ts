import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "../../types";
import { fetchTravelContextsByContactIds } from "./contact-travel-context";

type FakeRow = Record<string, unknown>;
type FakeDb = { contact_travel_context_snapshots: FakeRow[] };

const createFakeAdmin = (
	seed: Partial<FakeDb>,
	options: { missingTable?: boolean } = {},
) => {
	const db: FakeDb = { contact_travel_context_snapshots: [], ...seed };
	const calls: Array<{
		readonly table: string;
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
		private orderColumn: string | null = null;
		private orderAsc = true;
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
		order(column: string, opts?: { ascending?: boolean }) {
			this.orderColumn = column;
			this.orderAsc = opts?.ascending ?? true;
			return this;
		}
		// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
		then(
			resolve: (value: { data: FakeRow[] | null; error: unknown }) => unknown,
		) {
			calls.push({ table: this.table, filters: [...this.filters] });
			if (options.missingTable) {
				return Promise.resolve({
					data: null,
					error: {
						code: "42P01",
						message:
							'relation "contact_travel_context_snapshots" does not exist',
					},
				}).then(resolve);
			}
			return Promise.resolve({ data: this.rows(), error: null }).then(resolve);
		}
		private rows() {
			const filtered = db[this.table].filter((row) =>
				this.filters.every((filter) => {
					if (filter.column.startsWith("__in:")) {
						const column = filter.column.slice("__in:".length);
						return (filter.value as readonly unknown[]).includes(row[column]);
					}
					return row[filter.column] === filter.value;
				}),
			);
			if (this.orderColumn) {
				const col = this.orderColumn;
				filtered.sort((a, b) => {
					const av = String(a[col] ?? "");
					const bv = String(b[col] ?? "");
					return this.orderAsc ? av.localeCompare(bv) : bv.localeCompare(av);
				});
			}
			return filtered;
		}
	}

	return {
		admin: {
			from(table: keyof FakeDb) {
				return new Query(table);
			},
		} as unknown as SupabaseClient<Database>,
		calls,
	};
};

describe("contact travel context hydration", () => {
	it("maps and clamps a gb_travel_context_v1 snapshot, dropping surnames", async () => {
		const { admin, calls } = createFakeAdmin({
			contact_travel_context_snapshots: [
				{
					id: "snap-1",
					workspace_id: "ws-1",
					contact_id: "contact-1",
					client_master_data_id: "MID-123",
					version: "gb_travel_context_v1",
					snapshot_at: "2026-06-01T09:00:00.000Z",
					context: {
						party: {
							typicalPaxCount: 4,
							adultsCount: 2,
							childrenCount: 2,
							childrenAges: [7, 11, 999], // 999 is out of range -> dropped
							familyMembers: [
								{
									firstName: "Mario",
									lastName: "Rossi", // unknown key -> ignored by mapper
									role: "adult",
									age: 41,
								},
								{ firstName: "Luca", role: "child", age: 7 },
							],
							confidence: "high",
						},
						preferences: {
							flowDestinations: ["Puglia", "Sicilia", "Puglia"], // dedup
							flowNotes: "date flessibili, due bambini",
							confirmedDestinations: ["Calabria"],
						},
						history: {
							confirmedCount: 3,
							lastConfirmedTrip: {
								destination: "Calabria",
								departureDate: "2025-08-10",
								paxCount: 4,
								pricePerPax: 1050,
								services: ["Villaggio Porto Rhoca"],
							},
							recentQuotes: [{ destination: "Sardegna", paxCount: 4 }],
						},
						commercial: {
							avgConfirmedPerPax: 1000,
							lastPerPax: 1050,
							budgetSignals: ["historical_per_pax_900_1200"],
						},
						operatorHighlights: ["Famiglia: 2 adulti + 2 bambini (7, 11)"],
						promptSummary: "Family of 2 adults + 2 children aged 7 and 11.",
					},
				},
			],
		});

		const map = await fetchTravelContextsByContactIds(admin, "ws-1", [
			"contact-1",
		]);
		const entry = map.get("contact-1");
		expect(entry?.snapshotAt).toBe("2026-06-01T09:00:00.000Z");
		const travel = entry?.travel;
		expect(travel?.version).toBe("gb_travel_context_v1");
		expect(travel?.clientMasterDataId).toBe("MID-123");
		expect(travel?.party?.childrenAges).toEqual([7, 11]);
		expect(travel?.party?.confidence).toBe("high");
		// First names kept, surnames never surfaced.
		const member = travel?.party?.familyMembers?.[0];
		expect(member?.firstName).toBe("Mario");
		expect(member && "lastName" in member).toBe(false);
		expect(travel?.preferences?.flowDestinations).toEqual([
			"Puglia",
			"Sicilia",
		]);
		expect(travel?.history?.lastConfirmedTrip?.destination).toBe("Calabria");
		expect(travel?.commercial?.budgetSignals).toEqual([
			"historical_per_pax_900_1200",
		]);
		expect(calls).toContainEqual({
			table: "contact_travel_context_snapshots",
			filters: expect.arrayContaining([
				{ column: "workspace_id", value: "ws-1" },
			]),
		});
	});

	it("returns an empty map when the table is missing (early environments)", async () => {
		const { admin } = createFakeAdmin({}, { missingTable: true });
		const map = await fetchTravelContextsByContactIds(admin, "ws-1", [
			"contact-1",
		]);
		expect(map.size).toBe(0);
	});

	it("ignores rows from a different workspace and keeps the freshest per contact", async () => {
		const { admin } = createFakeAdmin({
			contact_travel_context_snapshots: [
				{
					id: "snap-old",
					workspace_id: "ws-1",
					contact_id: "contact-1",
					version: "gb_travel_context_v1",
					snapshot_at: "2026-01-01T00:00:00.000Z",
					context: { operatorHighlights: ["old"] },
				},
				{
					id: "snap-new",
					workspace_id: "ws-1",
					contact_id: "contact-1",
					version: "gb_travel_context_v1",
					snapshot_at: "2026-06-01T00:00:00.000Z",
					context: { operatorHighlights: ["new"] },
				},
				{
					id: "snap-other-ws",
					workspace_id: "ws-2",
					contact_id: "contact-1",
					version: "gb_travel_context_v1",
					snapshot_at: "2026-07-01T00:00:00.000Z",
					context: { operatorHighlights: ["leak"] },
				},
			],
		});
		const map = await fetchTravelContextsByContactIds(admin, "ws-1", [
			"contact-1",
		]);
		expect(map.get("contact-1")?.travel.operatorHighlights).toEqual(["new"]);
	});

	it("drops a snapshot whose context has no useful fields", async () => {
		const { admin } = createFakeAdmin({
			contact_travel_context_snapshots: [
				{
					id: "snap-empty",
					workspace_id: "ws-1",
					contact_id: "contact-1",
					version: "gb_travel_context_v1",
					snapshot_at: "2026-06-01T00:00:00.000Z",
					context: {},
				},
			],
		});
		const map = await fetchTravelContextsByContactIds(admin, "ws-1", [
			"contact-1",
		]);
		expect(map.size).toBe(0);
	});

	it("returns an empty map for no contact ids without querying", async () => {
		const { admin, calls } = createFakeAdmin({});
		const map = await fetchTravelContextsByContactIds(admin, "ws-1", []);
		expect(map.size).toBe(0);
		expect(calls).toEqual([]);
	});
});
