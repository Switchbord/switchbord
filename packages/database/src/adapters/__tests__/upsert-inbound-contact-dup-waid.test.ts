// Regression test for the 2026-07-07 "inbound received but not in /inbox" incident.
//
// `upsertInboundContact` loads the existing contact by (workspace_id, wa_id).
// `wa_id` has NO unique constraint, and a workspace can hold more than one
// contact row for the same wa_id (e.g. a legacy history row whose `phone_e164`
// was masked to `+393****NNNN` by a redaction pass, plus a newer real-E.164 row
// created by a recent inbound — differing `phone_e164` means the
// `(workspace_id, phone_e164)` unique constraint never merged them).
//
// The original code used `.maybeSingle()` on that lookup, which PostgREST
// answers with an ERROR ("JSON object requested, multiple (or no) rows
// returned") when >1 row matches. That threw inside the webhook worker, wedged
// the `process_webhook_event` outbox job at status=pending forever, and the
// inbound message was never written to a conversation — so it silently never
// appeared in /inbox. The fix reads up to 2 rows ordered by created_at and
// deterministically takes the oldest, so a duplicate can never crash ingestion.

import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "../../types";
import { upsertInboundContact } from "../contacts";

type Row = Record<string, unknown>;

// Minimal fake Supabase client for the `contacts` table that faithfully models
// PostgREST terminal-operator semantics:
//   - `.maybeSingle()` / `.single()` ERROR when the filtered set has >1 row
//     (this is the exact behavior that broke production).
//   - `.limit(n)` + array await returns up to n filtered rows.
// Only the surface `upsertInboundContact` touches is implemented.
const buildFakeContactsAdmin = (seed: Row[]) => {
	const rows: Row[] = seed.map((r) => ({ ...r }));

	const from = (table: string) => {
		if (table !== "contacts") {
			throw new Error(`Unsupported fake table: ${table}`);
		}
		const state = {
			filters: [] as Array<[string, unknown]>,
			limit: undefined as number | undefined,
			pendingInsert: null as Row | null,
			pendingUpdate: null as Row | null,
		};
		const match = (row: Row) =>
			state.filters.every(([col, val]) => row[col] === val);
		const filtered = () => rows.filter(match);

		const api: Record<string, unknown> = {
			select: () => api,
			order: () => api,
			eq: (col: string, val: unknown) => {
				state.filters.push([col, val]);
				return api;
			},
			limit: (n: number) => {
				state.limit = n;
				return api;
			},
			// Awaited directly (no terminal .single): returns an array, capped by limit.
			// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
			then: (resolve: (value: { data: Row[]; error: null }) => unknown) => {
				const data = filtered().slice(0, state.limit ?? filtered().length);
				return Promise.resolve({ data, error: null }).then(resolve);
			},
			maybeSingle: async () => {
				const set = filtered();
				if (set.length > 1) {
					// Mirror the real PostgREST error that wedged the pipeline.
					return {
						data: null,
						error: {
							message: "JSON object requested, multiple (or no) rows returned",
						},
					};
				}
				return { data: set[0] ?? null, error: null };
			},
			single: async () => {
				const set = filtered();
				if (set.length !== 1) {
					return {
						data: null,
						error: {
							message: "JSON object requested, multiple (or no) rows returned",
						},
					};
				}
				return { data: set[0], error: null };
			},
			insert: (value: Row) => {
				state.pendingInsert = value;
				return {
					select: () => ({
						single: async () => {
							const created = {
								id: `contact-${rows.length + 1}`,
								created_at: "2026-07-07T21:00:00.000Z",
								updated_at: "2026-07-07T21:00:00.000Z",
								...state.pendingInsert,
							};
							rows.push(created);
							return { data: created, error: null };
						},
					}),
				};
			},
			update: (value: Row) => {
				state.pendingUpdate = value;
				return {
					eq: (col: string, val: unknown) => {
						state.filters.push([col, val]);
						return {
							select: () => ({
								single: async () => {
									const target = filtered()[0];
									if (!target)
										return { data: null, error: { message: "no rows" } };
									Object.assign(target, state.pendingUpdate);
									return { data: target, error: null };
								},
							}),
						};
					},
				};
			},
		};
		return api;
	};

	return {
		admin: { from } as unknown as SupabaseClient<Database>,
		rows,
	};
};

describe("upsertInboundContact — tolerant of duplicate contacts by wa_id", () => {
	const workspaceId = "ws-1";
	const waId = "393461234567";

	it("does NOT throw when two contact rows share the same wa_id (masked + real phone)", async () => {
		const { admin } = buildFakeContactsAdmin([
			// Legacy/history row: phone_e164 masked by a redaction pass.
			{
				id: "contact-history",
				workspace_id: workspaceId,
				wa_id: waId,
				phone_e164: "+393****4567",
				name: "Mario Rossi",
				created_at: "2026-04-22T01:13:36.000Z",
			},
			// Newer thin row created by a recent inbound, with the real E.164.
			{
				id: "contact-new",
				workspace_id: workspaceId,
				wa_id: waId,
				phone_e164: "+393461234567",
				name: "Mario",
				created_at: "2026-06-17T19:00:23.000Z",
			},
		]);

		await expect(
			upsertInboundContact(admin, workspaceId, {
				waId,
				profileName: "Mario",
				timestamp: "2026-07-07T20:50:13.000Z",
			}),
		).resolves.toMatchObject({ isNew: false });
	});

	it("deterministically resolves the OLDEST (history-bearing) row on a wa_id duplicate", async () => {
		const { admin } = buildFakeContactsAdmin([
			{
				id: "contact-history",
				workspace_id: workspaceId,
				wa_id: waId,
				phone_e164: "+393****4567",
				name: "Mario Rossi",
				created_at: "2026-04-22T01:13:36.000Z",
			},
			{
				id: "contact-new",
				workspace_id: workspaceId,
				wa_id: waId,
				phone_e164: "+393461234567",
				name: "Mario",
				created_at: "2026-06-17T19:00:23.000Z",
			},
		]);

		const result = await upsertInboundContact(admin, workspaceId, {
			waId,
			profileName: "Mario",
			timestamp: "2026-07-07T20:50:13.000Z",
		});

		expect(result.isNew).toBe(false);
		expect(result.contact.id).toBe("contact-history");
	});

	it("still creates a new contact when none exists (happy path unchanged)", async () => {
		const { admin, rows } = buildFakeContactsAdmin([]);

		const result = await upsertInboundContact(admin, workspaceId, {
			waId,
			profileName: "Mario",
			timestamp: "2026-07-07T20:50:13.000Z",
		});

		expect(result.isNew).toBe(true);
		expect(result.contact.wa_id).toBe(waId);
		expect(rows).toHaveLength(1);
	});

	it("resolves a single existing contact by wa_id (single-row path unchanged)", async () => {
		const { admin } = buildFakeContactsAdmin([
			{
				id: "contact-solo",
				workspace_id: workspaceId,
				wa_id: waId,
				phone_e164: "+393461234567",
				name: "Mario",
				created_at: "2026-06-17T19:00:23.000Z",
			},
		]);

		const result = await upsertInboundContact(admin, workspaceId, {
			waId,
			profileName: "Mario",
			timestamp: "2026-07-07T20:50:13.000Z",
		});

		expect(result.isNew).toBe(false);
		expect(result.contact.id).toBe("contact-solo");
	});
});
