import { beforeEach, describe, expect, it, vi } from "vitest";
import { processScheduledCampaigns } from "./campaign-scheduler";

const database = vi.hoisted(() => ({
	getDueScheduledCampaigns: vi.fn(),
	markCampaignProcessing: vi.fn(),
	dispatchCampaign: vi.fn(),
	markCampaignSent: vi.fn(),
	markCampaignFailed: vi.fn(),
	settleDrainingCampaigns: vi.fn(),
}));
vi.mock("@repo/database", () => database);
vi.mock("@repo/observability", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

const due = { id: "campaign", workspace_id: "tenant", name: "synthetic" };

describe("scheduled campaign settlement", () => {
	beforeEach(() => {
		vi.resetAllMocks();
		database.getDueScheduledCampaigns.mockResolvedValue([due]);
		database.markCampaignProcessing.mockResolvedValue(true);
	});

	it.each([
		0, 1, 200,
	])("does not mark sent after a batch of %i", async (total) => {
		database.dispatchCampaign.mockResolvedValue({
			total,
			dispatched: total,
			failed: 0,
			skipped: 0,
		});
		await processScheduledCampaigns();
		expect(database.dispatchCampaign).toHaveBeenCalledExactlyOnceWith(
			due.id,
			due.workspace_id,
		);
		expect(database.markCampaignSent).not.toHaveBeenCalled();
		expect(database.markCampaignFailed).not.toHaveBeenCalled();
	});

	it("rechecks draining campaigns even when there are no scheduled launches", async () => {
		database.getDueScheduledCampaigns.mockResolvedValue([]);
		await processScheduledCampaigns();
		expect(database.settleDrainingCampaigns).toHaveBeenCalledOnce();
		expect(database.dispatchCampaign).not.toHaveBeenCalled();
		expect(database.markCampaignProcessing).not.toHaveBeenCalled();
	});

	it("reports a dispatch exception only against its workspace", async () => {
		database.dispatchCampaign.mockRejectedValue(new Error("synthetic failure"));
		await processScheduledCampaigns();
		expect(database.markCampaignFailed).toHaveBeenCalledExactlyOnceWith(
			due.id,
			"synthetic failure",
			due.workspace_id,
		);
	});
});
