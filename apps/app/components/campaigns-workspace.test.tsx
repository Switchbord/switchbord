import type { Campaign } from "@repo/domain";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	CampaignsWorkspace,
	isPartiallySentDraftCampaign,
} from "./campaigns-workspace";

vi.mock("@/hooks/use-publish-margaret-context", () => ({
	usePublishMargaretContext: vi.fn(),
}));

const baseCampaign: Campaign = {
	id: "campaign-1",
	name: "Spring Sale",
	audience: "VIP Customers",
	status: "draft",
	sendStartAt: "2026-04-01T10:00:00.000Z",
	messageTemplate: "spring_sale_v1",
	queuedCount: 12,
	sentCount: 0,
	deliveredCount: 0,
	readCount: 0,
	failedCount: 0,
};

const renderWorkspace = (campaign: Campaign) =>
	render(
		<CampaignsWorkspace
			currentRole="admin"
			initialCampaigns={[campaign]}
			tags={[]}
			templates={[]}
		/>,
	);

describe("campaign partial-send safety", () => {
	beforeEach(() => {
		vi.stubGlobal("fetch", vi.fn());
		vi.stubGlobal(
			"confirm",
			vi.fn(() => true),
		);
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it("keeps clean queued drafts launchable", () => {
		renderWorkspace(baseCampaign);

		const startCampaignButton = screen.getByRole("button", {
			name: /start campaign/i,
		});
		expect(startCampaignButton.hasAttribute("disabled")).toBe(false);
		expect(screen.getByRole("button", { name: /^start$/i })).toBeDefined();
	});

	it("blocks launch for queued drafts with already-sent recipients and shows warning copy", () => {
		renderWorkspace({
			...baseCampaign,
			sentCount: 1,
		});

		expect(screen.queryAllByRole("button", { name: /^start$/i })).toHaveLength(
			0,
		);

		const startCampaignButton = screen.getByRole("button", {
			name: /start campaign/i,
		});
		expect(startCampaignButton.hasAttribute("disabled")).toBe(true);
		expect(
			screen.getAllByText(/partial send detected/i).length,
		).toBeGreaterThan(0);
		expect(
			screen.getAllByText(
				/this draft already has sent outcomes and needs reconciliation before it can be launched again/i,
			).length,
		).toBeGreaterThan(0);

		fireEvent.click(startCampaignButton);
		expect(fetch).not.toHaveBeenCalled();
	});

	it("identifies delivered, read, and failed draft counts as partial sends", () => {
		expect(
			isPartiallySentDraftCampaign({
				...baseCampaign,
				deliveredCount: 1,
			}),
		).toBe(true);
		expect(
			isPartiallySentDraftCampaign({
				...baseCampaign,
				readCount: 1,
			}),
		).toBe(true);
		expect(
			isPartiallySentDraftCampaign({
				...baseCampaign,
				failedCount: 1,
			}),
		).toBe(true);
		expect(isPartiallySentDraftCampaign(baseCampaign)).toBe(false);
		expect(
			isPartiallySentDraftCampaign({
				...baseCampaign,
				status: "running",
				sentCount: 1,
			}),
		).toBe(false);
	});
});
