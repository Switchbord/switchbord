import type { Campaign } from "@repo/domain";
import { describe, expect, it } from "vitest";
import { computeCampaignPerformance } from "./performance-data";

const campaign = (overrides: Partial<Campaign> = {}): Campaign => ({
	id: "campaign-1",
	name: "Spring Campaign",
	audience: "Spring contacts",
	status: "completed",
	messageTemplate: "spring_template",
	sentCount: 4,
	deliveredCount: 3,
	readCount: 1,
	failedCount: 0,
	...overrides,
});

describe("computeCampaignPerformance", () => {
	it("computes read rate from campaign-scoped WhatsApp provider read counts", () => {
		const rows = computeCampaignPerformance([campaign()]);

		expect(rows).toEqual([
			expect.objectContaining({
				campaignId: "campaign-1",
				messagesSent: 4,
				deliveryRate: 75,
				readRate: 25,
			}),
		]);
	});

	it("does not treat replies or shared templates as read proxies", () => {
		const rows = computeCampaignPerformance([
			campaign({ id: "campaign-1", sentCount: 10, readCount: 2 }),
			campaign({
				id: "campaign-2",
				name: "Same template campaign",
				sentCount: 10,
				readCount: 0,
			}),
		]);

		expect(rows).toEqual([
			expect.objectContaining({ campaignId: "campaign-1", readRate: 20 }),
			expect.objectContaining({ campaignId: "campaign-2", readRate: 0 }),
		]);
	});
});
