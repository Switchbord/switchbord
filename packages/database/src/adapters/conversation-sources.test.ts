/**
 * BORD-850: unit tests for the Conversation Sources helpers.
 *
 * These exercise the first-touch classification + daily bucketing logic by
 * passing a fake Supabase-like admin client whose `.from(table)` chain returns
 * canned rows per table. We assert the classification precedence, the channel
 * filter, daily bucketing, breakdown grouping, and empty-window behaviour.
 */

import { describe, expect, it } from "vitest";
import {
	getConversationSourceBreakdown,
	getConversationSourcesByDay,
} from "./conversation-sources";

type CannedResult = { data: unknown; error: { message: string } | null };
type RecordedCall = { method: string; args: unknown[] };

/**
 * Build a per-table mock. `tables` maps a table name to its canned result.
 * Each `.from(table)` returns a fresh chainable thenable resolving to that
 * table's result, and records every chained call into `callsByTable`.
 */
const mockAdmin = (
	tables: Record<string, CannedResult>,
): { admin: unknown; callsByTable: Record<string, RecordedCall[]> } => {
	const callsByTable: Record<string, RecordedCall[]> = {};
	const makeProxy = (table: string): Record<string, unknown> => {
		const result = tables[table] ?? { data: [], error: null };
		const calls: RecordedCall[] = [];
		callsByTable[table] = calls;
		const thenable: PromiseLike<CannedResult> & Record<string, unknown> = {
			// biome-ignore lint/suspicious/noThenProperty: intentional thenable mock of Supabase query builder
			then: (onfulfilled?: (value: CannedResult) => unknown) =>
				Promise.resolve(onfulfilled ? onfulfilled(result) : result),
		};
		const proxy: Record<string, unknown> = new Proxy(thenable, {
			get(target, prop) {
				if (prop === "then") return target.then;
				return (...args: unknown[]) => {
					calls.push({ method: String(prop), args });
					return proxy;
				};
			},
		});
		return proxy;
	};
	return {
		admin: { from: (table: string) => makeProxy(table) },
		callsByTable,
	};
};

const ok = (data: unknown): CannedResult => ({ data, error: null });

describe("getConversationSourcesByDay (BORD-850)", () => {
	it("classifies by first-touch precedence: attributed beats campaign-linked", async () => {
		const { admin } = mockAdmin({
			conversations: ok([
				// Both attributed AND campaign-linked -> must be meta_ad.
				{
					id: "c1",
					channel_id: "ch-1",
					campaign_id: "camp-1",
					created_at: "2026-06-01T10:00:00.000Z",
				},
				// campaign-linked only -> campaign.
				{
					id: "c2",
					channel_id: "ch-1",
					campaign_id: "camp-1",
					created_at: "2026-06-01T11:00:00.000Z",
				},
				// neither -> organic.
				{
					id: "c3",
					channel_id: "ch-1",
					campaign_id: null,
					created_at: "2026-06-01T12:00:00.000Z",
				},
			]),
			conversation_attributions: ok([
				{ conversation_id: "c1", first_seen_at: "2026-06-01T09:00:00.000Z" },
			]),
		});

		const rows = await getConversationSourcesByDay(admin as never, "ws-1");
		expect(rows).toHaveLength(1);
		expect(rows[0]).toEqual({
			date: "2026-06-01",
			organic: 1,
			campaign: 1,
			meta_ad: 1,
		});
	});

	it("buckets conversations across multiple days, sorted asc", async () => {
		const { admin } = mockAdmin({
			conversations: ok([
				{ id: "a", channel_id: "ch-1", campaign_id: null, created_at: "2026-06-03T08:00:00.000Z" },
				{ id: "b", channel_id: "ch-1", campaign_id: null, created_at: "2026-06-01T08:00:00.000Z" },
				{ id: "c", channel_id: "ch-1", campaign_id: null, created_at: "2026-06-01T20:00:00.000Z" },
			]),
			conversation_attributions: ok([]),
		});

		const rows = await getConversationSourcesByDay(admin as never, "ws-1");
		expect(rows.map((r) => r.date)).toEqual(["2026-06-01", "2026-06-03"]);
		expect(rows[0].organic).toBe(2);
		expect(rows[1].organic).toBe(1);
	});

	it("applies the channel filter via .eq(channel_id, ...)", async () => {
		const { admin, callsByTable } = mockAdmin({
			conversations: ok([]),
			conversation_attributions: ok([]),
		});

		await getConversationSourcesByDay(admin as never, "ws-1", {
			channelId: "ch-42",
		});

		const eqCalls = callsByTable.conversations.filter((c) => c.method === "eq");
		expect(
			eqCalls.some(
				(c) => c.args[0] === "channel_id" && c.args[1] === "ch-42",
			),
		).toBe(true);
	});

	it("returns [] for an empty window", async () => {
		const { admin } = mockAdmin({
			conversations: ok([]),
			conversation_attributions: ok([]),
		});
		const rows = await getConversationSourcesByDay(admin as never, "ws-1");
		expect(rows).toEqual([]);
	});

	it("fails open to [] on conversations query error", async () => {
		const { admin } = mockAdmin({
			conversations: { data: null, error: { message: "boom" } },
			conversation_attributions: ok([]),
		});
		const rows = await getConversationSourcesByDay(admin as never, "ws-1");
		expect(rows).toEqual([]);
	});
});

describe("getConversationSourceBreakdown (BORD-850)", () => {
	it("groups campaign-source conversations by campaign and joins names", async () => {
		const { admin } = mockAdmin({
			conversations: ok([
				{ id: "c1", channel_id: "ch-1", campaign_id: "camp-1", created_at: "2026-06-01T10:00:00.000Z" },
				{ id: "c2", channel_id: "ch-1", campaign_id: "camp-1", created_at: "2026-06-02T10:00:00.000Z" },
				{ id: "c3", channel_id: "ch-1", campaign_id: "camp-2", created_at: "2026-06-02T10:00:00.000Z" },
				// attributed -> excluded from campaign breakdown (first-touch).
				{ id: "c4", channel_id: "ch-1", campaign_id: "camp-1", created_at: "2026-06-02T10:00:00.000Z" },
			]),
			conversation_attributions: ok([
				{ conversation_id: "c4", first_seen_at: "2026-06-02T09:00:00.000Z" },
			]),
			campaigns: ok([
				{ id: "camp-1", name: "Summer Sale" },
				{ id: "camp-2", name: "Winter Promo" },
			]),
		});

		const rows = await getConversationSourceBreakdown(
			admin as never,
			"ws-1",
			"campaign",
		);
		expect(rows).toHaveLength(2);
		expect(rows[0]).toMatchObject({ id: "camp-1", name: "Summer Sale", total: 2 });
		expect(rows[0].byDay).toEqual([
			{ date: "2026-06-01", count: 1 },
			{ date: "2026-06-02", count: 1 },
		]);
		expect(rows[1]).toMatchObject({ id: "camp-2", name: "Winter Promo", total: 1 });
	});

	it("groups meta_ad-source conversations by meta campaign with labels", async () => {
		const { admin } = mockAdmin({
			conversations: ok([
				{ id: "c1", channel_id: "ch-1", campaign_id: null, created_at: "2026-06-01T10:00:00.000Z" },
				{ id: "c2", channel_id: "ch-1", campaign_id: "camp-x", created_at: "2026-06-01T10:00:00.000Z" },
				// not attributed -> excluded from meta_ad breakdown.
				{ id: "c3", channel_id: "ch-1", campaign_id: "camp-y", created_at: "2026-06-01T10:00:00.000Z" },
			]),
			conversation_attributions: ok([
				{
					conversation_id: "c1",
					first_seen_at: "2026-06-01T09:00:00.000Z",
					source_id: "src-1",
					meta_campaign_id: "mc-1",
					meta_campaign_name: "Meta Campaign One",
					meta_ad_id: "ad-1",
					meta_ad_name: "Ad One",
				},
				{
					conversation_id: "c2",
					first_seen_at: "2026-06-01T09:00:00.000Z",
					source_id: "src-2",
					meta_campaign_id: "mc-1",
					meta_campaign_name: "Meta Campaign One",
					meta_ad_id: "ad-2",
					meta_ad_name: "Ad Two",
				},
			]),
		});

		const rows = await getConversationSourceBreakdown(
			admin as never,
			"ws-1",
			"meta_ad",
		);
		expect(rows).toHaveLength(1);
		expect(rows[0]).toMatchObject({
			id: "mc-1",
			name: "Meta Campaign One",
			total: 2,
		});
	});

	it("returns [] when no conversations match the source", async () => {
		const { admin } = mockAdmin({
			conversations: ok([]),
			conversation_attributions: ok([]),
			campaigns: ok([]),
		});
		const rows = await getConversationSourceBreakdown(
			admin as never,
			"ws-1",
			"campaign",
		);
		expect(rows).toEqual([]);
	});
});
