/**
 * BORD-852: unit tests for syncWorkspaceBillingMetrics (billing ingestion).
 *
 * Mocks the vault-store + global fetch (same pattern as
 * meta-campaign-comparison.test.ts). Covers:
 *  - configured=false when no channel has a waba_id (no fetch)
 *  - configured=false when a waba exists but no token resolves (no fetch)
 *  - happy path: currency from base node, pricing_analytics + analytics upserts
 *    with the correct onConflict shape, token in Bearer header (NOT in URL)
 *  - fail-open: a Graph failure does not throw and is folded into error
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const secretByKind = new Map<string, string | undefined>();
vi.mock("../vault-store", () => ({
	readWorkspaceSecret: vi.fn(async (input: { kind: string }) =>
		secretByKind.get(input.kind),
	),
}));

vi.mock("@repo/whatsapp", () => ({ META_API_VERSION_DEFAULT: "v25.0" }));
vi.mock("../../keys", () => ({ keys: () => ({}) }));

import { syncWorkspaceBillingMetrics } from "./whatsapp-billing-ingest";

// ── Configurable Supabase mock ──
// Each table returns a result; the thenable proxy records chained calls and
// resolves to that result. upsert() returns the proxy (thenable) so an awaited
// `.upsert(...)` resolves to the table result.
type TableResult = { data: unknown; error: { message: string } | null };

const makeAdmin = (tables: Record<string, TableResult>) => {
	const calls: { table: string; method: string; args: unknown[] }[] = [];
	return {
		admin: {
			from(table: string) {
				const result = tables[table] ?? { data: [], error: null };
				const thenable: PromiseLike<TableResult> & Record<string, unknown> = {
					// biome-ignore lint/suspicious/noThenProperty: intentional thenable mock
					then: (onfulfilled?: (value: TableResult) => unknown) =>
						Promise.resolve(onfulfilled ? onfulfilled(result) : result),
				};
				const proxy: Record<string, unknown> = new Proxy(thenable, {
					get(target, prop) {
						if (prop === "then") return target.then;
						return (...args: unknown[]) => {
							calls.push({ table, method: String(prop), args });
							return proxy;
						};
					},
				});
				return proxy;
			},
		},
		calls,
	};
};

const okResponse = (body: unknown): Response =>
	({
		ok: true,
		status: 200,
		text: async () => JSON.stringify(body),
	}) as unknown as Response;

const errResponse = (status: number, body: unknown): Response =>
	({
		ok: false,
		status,
		text: async () => JSON.stringify(body),
	}) as unknown as Response;

const FETCH = vi.fn();

beforeEach(() => {
	secretByKind.clear();
	FETCH.mockReset();
	vi.stubGlobal("fetch", FETCH);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("syncWorkspaceBillingMetrics (BORD-852)", () => {
	it("returns configured=false and makes NO fetch when no channel has a waba_id", async () => {
		const { admin } = makeAdmin({ channels: { data: [], error: null } });
		const result = await syncWorkspaceBillingMetrics(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);
		expect(result.configured).toBe(false);
		expect(result.daysIngested).toBe(0);
		expect(FETCH).not.toHaveBeenCalled();
	});

	it("skips placeholder/non-real WABA ids without calling Meta", async () => {
		const { admin } = makeAdmin({
			channels: {
				data: [
					{ id: "test-1", waba_id: "waba-1" },
					{ id: "test-2", waba_id: "0" },
				],
				error: null,
			},
		});
		secretByKind.set("meta-ads-token", "ADS_TOKEN");
		const result = await syncWorkspaceBillingMetrics(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);
		expect(result.configured).toBe(false);
		expect(FETCH).not.toHaveBeenCalled();
	});

	it("returns configured=false and NO fetch when a waba exists but no token resolves", async () => {
		const { admin } = makeAdmin({
			channels: {
				data: [{ id: "ch-1", waba_id: "1521005712715549" }],
				error: null,
			},
		});
		const result = await syncWorkspaceBillingMetrics(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);
		expect(result.configured).toBe(false);
		expect(FETCH).not.toHaveBeenCalled();
	});

	it("falls back to meta-access-token when meta-ads-token is absent", async () => {
		const { admin } = makeAdmin({
			channels: {
				data: [{ id: "ch-1", waba_id: "1521005712715549" }],
				error: null,
			},
			whatsapp_billing_daily: { data: null, error: null },
			whatsapp_messaging_daily: { data: null, error: null },
		});
		secretByKind.set("meta-access-token", "FALLBACK_TOKEN");
		// base node, then pricing_analytics, then analytics.
		FETCH.mockResolvedValueOnce(
			okResponse({ id: "1521005712715549", currency: "EUR" }),
		)
			.mockResolvedValueOnce(okResponse({ pricing_analytics: { data: [] } }))
			.mockResolvedValueOnce(okResponse({ analytics: { data_points: [] } }));

		const result = await syncWorkspaceBillingMetrics(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);
		expect(result.configured).toBe(true);
		expect(FETCH).toHaveBeenCalled();
		// token in Bearer header, never in URL.
		const [url, init] = FETCH.mock.calls[0];
		expect(String(url)).not.toContain("FALLBACK_TOKEN");
		expect((init as RequestInit).headers).toEqual({
			Authorization: "Bearer FALLBACK_TOKEN",
		});
	});

	it("upserts pricing + messaging rows with the correct onConflict keys", async () => {
		const { admin, calls } = makeAdmin({
			channels: {
				data: [{ id: "ch-1", waba_id: "1521005712715549" }],
				error: null,
			},
			whatsapp_billing_daily: { data: null, error: null },
			whatsapp_messaging_daily: { data: null, error: null },
		});
		secretByKind.set("meta-ads-token", "ADS_TOKEN");
		FETCH.mockResolvedValueOnce(
			okResponse({ id: "1521005712715549", currency: "EUR" }),
		)
			.mockResolvedValueOnce(
				okResponse({
					pricing_analytics: {
						data: [
							{
								data_points: [
									{
										start: 1749340800, // 2025-06-08
										end: 1749427200,
										pricing_type: "REGULAR",
										pricing_category: "MARKETING",
										volume: 1189,
										cost: 68.0108,
									},
									{
										start: 1749340800,
										end: 1749427200,
										pricing_type: "FREE_CUSTOMER_SERVICE",
										pricing_category: "SERVICE",
										volume: 400,
										cost: 0,
									},
								],
							},
						],
					},
				}),
			)
			.mockResolvedValueOnce(
				okResponse({
					analytics: {
						data_points: [
							{
								start: 1749340800,
								end: 1749427200,
								sent: 1000,
								delivered: 950,
							},
						],
					},
				}),
			);

		const result = await syncWorkspaceBillingMetrics(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);

		expect(result.configured).toBe(true);
		expect(result.channelsProcessed).toBe(1);
		expect(result.daysIngested).toBe(1);
		expect(result.error).toBeUndefined();

		// The pricing_analytics request must be URL-encoded exactly once. If the
		// dimensions payload is pre-encoded before fetchGraph encodes `fields`, Meta
		// sees `%255B...%255D` and rejects/ignores dimensions.
		const pricingUrl = String(FETCH.mock.calls[1]?.[0] ?? "");
		expect(pricingUrl).toContain("pricing_analytics.start");
		expect(pricingUrl).not.toContain("%255B");
		expect(pricingUrl).toContain(
			"%5B%22PRICING_CATEGORY%22%2C%22PRICING_TYPE%22%5D",
		);

		const billingUpsert = calls.find(
			(c) => c.table === "whatsapp_billing_daily" && c.method === "upsert",
		);
		expect(billingUpsert).toBeTruthy();
		const billingRows = billingUpsert?.args[0] as Array<
			Record<string, unknown>
		>;
		expect(billingRows).toHaveLength(2);
		expect(billingRows[0]).toMatchObject({
			workspace_id: "ws-1",
			channel_id: "ch-1",
			waba_id: "1521005712715549",
			pricing_category: "MARKETING",
			pricing_type: "REGULAR",
			currency: "EUR",
			message_volume: 1189,
			charge_amount: 68.0108,
		});
		expect(billingUpsert?.args[1]).toEqual({
			onConflict: "workspace_id,waba_id,date,pricing_category,pricing_type",
		});

		const messagingUpsert = calls.find(
			(c) => c.table === "whatsapp_messaging_daily" && c.method === "upsert",
		);
		expect(messagingUpsert).toBeTruthy();
		expect(messagingUpsert?.args[1]).toEqual({
			onConflict: "workspace_id,waba_id,date",
		});
		const messagingRows = messagingUpsert?.args[0] as Array<
			Record<string, unknown>
		>;
		expect(messagingRows[0]).toMatchObject({ sent: 1000, delivered: 950 });
	});

	it("fails open (no throw) and sets error when the base node Graph call fails", async () => {
		const { admin, calls } = makeAdmin({
			channels: {
				data: [{ id: "ch-1", waba_id: "1521005712715549" }],
				error: null,
			},
		});
		secretByKind.set("meta-ads-token", "ADS_TOKEN");
		FETCH.mockResolvedValueOnce(
			errResponse(190, { error: { code: 190, message: "bad token" } }),
		);

		const result = await syncWorkspaceBillingMetrics(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);
		// Token resolved -> configured true; base failed -> error set, 0 days.
		expect(result.configured).toBe(true);
		expect(result.error).toBe("meta_graph_190");
		expect(result.channelsProcessed).toBe(0);
		expect(result.daysIngested).toBe(0);
		// No upserts attempted.
		expect(calls.some((c) => c.method === "upsert")).toBe(false);
	});

	it("fails open (no throw) when fetch rejects entirely", async () => {
		const { admin } = makeAdmin({
			channels: {
				data: [{ id: "ch-1", waba_id: "1521005712715549" }],
				error: null,
			},
		});
		secretByKind.set("meta-ads-token", "ADS_TOKEN");
		FETCH.mockRejectedValue(new Error("network down"));

		const result = await syncWorkspaceBillingMetrics(
			// biome-ignore lint/suspicious/noExplicitAny: test double
			admin as any,
			"ws-1",
		);
		expect(result.error).toBe("meta_graph_network_error");
		expect(result.daysIngested).toBe(0);
	});
});
