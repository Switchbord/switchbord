/**
 * BORD-852: unit tests for getBillingMatrix (the Billing tab read path).
 *
 * Exercises the matrix shaping over the local rollup tables using a per-table
 * Supabase mock (same thenable-proxy pattern as conversation-sources.test.ts):
 * currency resolution, delivered-by-category aggregation, free vs paid split,
 * total charge sum, channel filter, and fail-open behaviour on DB error.
 */

import { describe, expect, it } from "vitest";
import { getBillingMatrix } from "./billing-insights";

type CannedResult = { data: unknown; error: { message: string } | null };
type RecordedCall = { method: string; args: unknown[] };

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

describe("getBillingMatrix (BORD-852)", () => {
	it("returns configured=false zeros when both tables are empty", async () => {
		const { admin } = mockAdmin({
			whatsapp_billing_daily: ok([]),
			whatsapp_messaging_daily: ok([]),
		});
		const result = await getBillingMatrix(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);
		expect(result.configured).toBe(false);
		expect(result.messagesSent).toBe(0);
		expect(result.totalCharges).toBe(0);
		expect(result.deliveredByCategory).toEqual([]);
		expect(result.currency).toBe("USD");
	});

	it("aggregates currency, categories, free/paid split, and total charges", async () => {
		const { admin } = mockAdmin({
			whatsapp_billing_daily: ok([
				{
					pricing_category: "MARKETING",
					pricing_type: "REGULAR",
					currency: "EUR",
					message_volume: 1189,
					charge_amount: "68.0108",
					synced_at: "2026-06-08T10:00:00.000Z",
				},
				{
					pricing_category: "MARKETING",
					pricing_type: "REGULAR",
					currency: "EUR",
					message_volume: 100,
					charge_amount: 5.5,
					synced_at: "2026-06-08T11:00:00.000Z",
				},
				{
					pricing_category: "UTILITY",
					pricing_type: "REGULAR",
					currency: "EUR",
					message_volume: 50,
					charge_amount: 2,
					synced_at: "2026-06-08T09:00:00.000Z",
				},
				{
					pricing_category: "SERVICE",
					pricing_type: "FREE_CUSTOMER_SERVICE",
					currency: "EUR",
					message_volume: 400,
					charge_amount: 0,
					synced_at: "2026-06-08T08:00:00.000Z",
				},
				{
					pricing_category: "MARKETING",
					pricing_type: "FREE_ENTRY_POINT",
					currency: "EUR",
					message_volume: 25,
					charge_amount: 0,
					synced_at: "2026-06-08T08:30:00.000Z",
				},
			]),
			whatsapp_messaging_daily: ok([
				{
					sent: 1000,
					delivered: 950,
					synced_at: "2026-06-08T12:00:00.000Z",
				},
				{ sent: 500, delivered: 480, synced_at: "2026-06-07T12:00:00.000Z" },
			]),
		});

		const result = await getBillingMatrix(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);

		expect(result.configured).toBe(true);
		expect(result.currency).toBe("EUR");
		expect(result.messagesSent).toBe(1500);
		expect(result.messagesDelivered).toBe(1430);

		// delivered-by-category rolls up all volume (free + paid) per category.
		const marketing = result.deliveredByCategory.find(
			(c) => c.category === "MARKETING",
		);
		expect(marketing?.volume).toBe(1189 + 100 + 25);
		const service = result.deliveredByCategory.find(
			(c) => c.category === "SERVICE",
		);
		expect(service?.volume).toBe(400);

		// free split by type.
		const freeCs = result.freeByType.find(
			(t) => t.type === "FREE_CUSTOMER_SERVICE",
		);
		expect(freeCs?.volume).toBe(400);
		const freeEntry = result.freeByType.find(
			(t) => t.type === "FREE_ENTRY_POINT",
		);
		expect(freeEntry?.volume).toBe(25);

		// paid by category excludes free rows.
		const paidMarketing = result.paidByCategory.find(
			(c) => c.category === "MARKETING",
		);
		expect(paidMarketing?.volume).toBe(1289); // 1189 + 100 (no free)
		expect(paidMarketing?.charge).toBeCloseTo(73.5108, 4);

		// total charges = sum of paid charges only.
		expect(result.totalCharges).toBeCloseTo(68.0108 + 5.5 + 2, 4);

		// lastSyncedAt is the max synced_at across both tables.
		expect(result.lastSyncedAt).toBe("2026-06-08T12:00:00.000Z");
	});

	it("fails open with configured=false when the billing read errors", async () => {
		const { admin } = mockAdmin({
			whatsapp_billing_daily: { data: null, error: { message: "boom" } },
			whatsapp_messaging_daily: ok([]),
		});
		const result = await getBillingMatrix(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);
		expect(result.configured).toBe(false);
		expect(result.totalCharges).toBe(0);
		expect(result.messagesSent).toBe(0);
	});

	it("applies the channel filter via eq(channel_id, ...) on both tables", async () => {
		const { admin, callsByTable } = mockAdmin({
			whatsapp_billing_daily: ok([]),
			whatsapp_messaging_daily: ok([]),
		});
		await getBillingMatrix(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
			{ channelId: "ch-9" },
		);
		const billingEqCalls = callsByTable.whatsapp_billing_daily.filter(
			(c) => c.method === "eq",
		);
		expect(
			billingEqCalls.some(
				(c) => c.args[0] === "channel_id" && c.args[1] === "ch-9",
			),
		).toBe(true);
		const messagingEqCalls = callsByTable.whatsapp_messaging_daily.filter(
			(c) => c.method === "eq",
		);
		expect(
			messagingEqCalls.some(
				(c) => c.args[0] === "channel_id" && c.args[1] === "ch-9",
			),
		).toBe(true);
	});
});
