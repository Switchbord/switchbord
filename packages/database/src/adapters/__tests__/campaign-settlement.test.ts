import { createClient } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import type { Database } from "../../../types";
import { settleCampaignDispatchInSupabase } from "../campaign-settlement";

const campaign = {
	id: "aabbccdd-1234-5678-90ab-001122334455",
	workspace_id: "tenant",
	updated_at: "2026-01-01T00:00:00.123456+00:00",
	metadata: { keep: true },
};

const fixture = (jobs: Response) => {
	const requests: URLSearchParams[] = [];
	const writes: unknown[] = [];
	const admin = createClient<Database>("http://127.0.0.1", "test", {
		global: {
			fetch: async (url, init) => {
				const request = new URL(String(url));
				requests.push(request.searchParams);
				if (init?.method === "PATCH") {
					writes.push(JSON.parse(String(init.body)));
					return Response.json([{ id: campaign.id }]);
				}
				return request.pathname.endsWith("/outbox_jobs")
					? jobs
					: Response.json([]);
			},
		},
	});
	return { admin, requests, writes };
};

describe("campaign settlement requests", () => {
	it("reads blockers in producer order before a scoped, versioned running-only update", async () => {
		const { admin, requests, writes } = fixture(Response.json([]));
		await settleCampaignDispatchInSupabase(admin, campaign);
		expect(requests.map((params) => params.get("status"))).toEqual([
			"eq.queued",
			"eq.accepted",
			"in.(pending,rate_limited,running)",
			"eq.running",
		]);
		for (const params of requests)
			expect(params.get("workspace_id")).toBe("eq.tenant");
		for (const params of requests.slice(0, 3))
			expect(params.get("limit")).toBe("1");
		for (const params of requests.slice(0, 2))
			expect(params.get("campaign_id")).toBe(`eq.${campaign.id}`);
		expect(requests[1].get("message_id")).toBe("is.null");
		const filter = requests[2].get("payload->>campaignId") ?? "";
		expect(filter).toMatch(/^imatch\./);
		const pattern = new RegExp(filter.slice("imatch.".length), "i");
		expect(pattern.test(campaign.id.toUpperCase())).toBe(true);
		expect(pattern.test(`${campaign.id}0`)).toBe(false);
		expect(pattern.test(`0${campaign.id}`)).toBe(false);
		expect(requests[3].get("id")).toBe(`eq.${campaign.id}`);
		expect(requests[3].get("updated_at")).toBe(`eq.${campaign.updated_at}`);
		expect(writes).toMatchObject([{ status: "completed" }]);
	});

	it.each([
		Response.json({ message: "synthetic failure" }, { status: 400 }),
		Response.json(null),
	])("does not infer an empty queue from a failed or missing outbox result", async (jobs) => {
		const { admin, writes } = fixture(jobs);
		await expect(
			settleCampaignDispatchInSupabase(admin, campaign),
		).rejects.toThrow("campaign settlement");
		expect(writes).toEqual([]);
	});
});
