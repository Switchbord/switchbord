import { describe, expect, it } from "vitest";

import {
	calculateEstimatedMetaCost,
	getMetaUsageByCampaign,
	getMetaUsageOverview,
	META_USAGE_CATEGORY_RATES_USD,
} from "./observability-meta-usage";

const makeAdmin = (tables: Record<string, unknown[]>) => ({
	from(table: string) {
		let rows = [...(tables[table] ?? [])] as Record<string, unknown>[];
		const query = {
			select() {
				return query;
			},
			eq(column: string, value: unknown) {
				rows = rows.filter((row) => row[column] === value);
				return query;
			},
			gte(column: string, value: string) {
				rows = rows.filter((row) => String(row[column]) >= value);
				return query;
			},
			in(column: string, values: readonly unknown[]) {
				rows = rows.filter((row) => values.includes(row[column]));
				return query;
			},
			order() {
				return query;
			},
			limit() {
				return Promise.resolve({ data: rows, error: null });
			},
		};
		return query;
	},
});

describe("Meta usage cost estimates", () => {
	it("uses Meta July 2025 per-delivered-template pricing semantics", () => {
		expect(calculateEstimatedMetaCost("marketing", 3, "it")).toBe(
			3 * META_USAGE_CATEGORY_RATES_USD.marketing.it,
		);
		expect(calculateEstimatedMetaCost("service", 10, "it")).toBe(0);
	});

	it("builds weekly and campaign-scoped Meta usage from workspace messaging events", async () => {
		const admin = makeAdmin({
			workspaces: [{ id: "ws-1" }],
			messaging_events: [
				{
					workspace_id: "ws-1",
					event_type: "message.status_updated",
					entity_id: "m-1",
					created_at: "2026-05-09T10:00:00.000Z",
					campaign_id: "campaign-1",
					payload: {
						status: "delivered",
						category: "marketing",
						countryCode: "it",
					},
				},
				{
					workspace_id: "ws-1",
					event_type: "message.status_updated",
					entity_id: "m-2",
					created_at: "2026-05-09T11:00:00.000Z",
					campaign_id: "campaign-1",
					payload: {
						status: "delivered",
						category: "utility",
						countryCode: "it",
					},
				},
				{
					workspace_id: "ws-1",
					event_type: "message.status_updated",
					entity_id: "m-1",
					created_at: "2026-05-09T12:00:00.000Z",
					campaign_id: "campaign-1",
					payload: { status: "read", category: "marketing", countryCode: "it" },
				},
				{
					workspace_id: "ws-1",
					event_type: "message.sent",
					entity_id: "m-4",
					created_at: "2026-05-09T13:00:00.000Z",
					campaign_id: "campaign-2",
					payload: { category: "marketing", countryCode: "gb" },
				},
			],
			campaigns: [
				{
					id: "campaign-1",
					workspace_id: "ws-1",
					name: "Futura May",
					status: "running",
				},
				{
					id: "campaign-2",
					workspace_id: "ws-1",
					name: "Undelivered",
					status: "draft",
				},
			],
		});

		const overview = await getMetaUsageOverview(admin as never, "ws-1", {
			now: new Date("2026-05-10T00:00:00.000Z"),
		});

		expect(overview.totals.deliveredTemplates).toBe(2);
		expect(overview.totals.read).toBe(1);
		expect(overview.totals.estimatedCostUsd).toBeCloseTo(
			META_USAGE_CATEGORY_RATES_USD.marketing.it +
				META_USAGE_CATEGORY_RATES_USD.utility.it,
		);
		expect(overview.byCategory).toEqual([
			expect.objectContaining({ category: "marketing", deliveredTemplates: 1 }),
			expect.objectContaining({ category: "utility", deliveredTemplates: 1 }),
		]);

		const campaigns = await getMetaUsageByCampaign(admin as never, "ws-1", {
			now: new Date("2026-05-10T00:00:00.000Z"),
		});
		expect(campaigns).toEqual([
			expect.objectContaining({
				campaignId: "campaign-1",
				campaignName: "Futura May",
				deliveredTemplates: 2,
			}),
		]);
	});
});
