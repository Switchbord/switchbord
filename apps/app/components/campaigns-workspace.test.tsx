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

const renderWorkspace = (campaign: Campaign) => {
	render(
		<CampaignsWorkspace
			currentRole="admin"
			initialCampaigns={[campaign]}
			tags={[]}
			templates={[]}
		/>,
	);
	fireEvent.click(screen.getByRole("button", { name: /Spring Sale/ }));
};

const expandAudienceDrilldown = () => {
	fireEvent.click(screen.getByRole("button", { name: /audience drilldown/i }));
};

const expandTemplateDrilldown = () => {
	fireEvent.click(screen.getByRole("button", { name: /template drilldown/i }));
};

describe("campaign partial-send safety", () => {
	beforeEach(() => {
		vi.stubGlobal("fetch", vi.fn());
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it("never treats a bare queued count as a launchable draft", () => {
		renderWorkspace(baseCampaign);
		expect(
			screen.queryByRole("button", { name: /start|stage|launch/i }),
		).toBeNull();
		expect(screen.getByText(/legacy or custom/i)).toBeDefined();
		expect(fetch).not.toHaveBeenCalled();
	});

	it("blocks launch for queued drafts with already-sent recipients and shows warning copy", () => {
		renderWorkspace({
			...baseCampaign,
			sentCount: 1,
		});

		expect(
			screen.queryByRole("button", { name: /start|stage|launch/i }),
		).toBeNull();
		expect(
			screen.getAllByText(/partial send detected/i).length,
		).toBeGreaterThan(0);
		expect(
			screen.getAllByText(
				/this draft already has sent outcomes and needs reconciliation before it can be launched again/i,
			).length,
		).toBeGreaterThan(0);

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

describe("campaign selected preview drilldowns", () => {
	beforeEach(() => {
		vi.stubGlobal("fetch", vi.fn());
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it("shows tag labels, tag ids, and materialization counts in the expanded audience drilldown", () => {
		renderWorkspace({
			...baseCampaign,
			audience: "Futura tags",
			metadata: {
				audienceDefinition: {
					kind: "tags",
					tagIds: ["tag-futura", "tag-vip"],
					tagLabels: ["Futura", "VIP"],
				},
				materialization: {
					materializedCount: 42,
					skippedOptOutCount: 3,
					duplicateCount: 5,
					invalidCount: 2,
					materializedAt: "2026-04-01T09:00:00.000Z",
				},
			},
		});

		expandAudienceDrilldown();

		expect(screen.getByText("Tag audience")).toBeDefined();
		expect(screen.getAllByText("Futura tags").length).toBeGreaterThan(0);
		expect(screen.getByText("Futura")).toBeDefined();
		expect(screen.getByText("VIP")).toBeDefined();
		expect(screen.getByText("tag-futura")).toBeDefined();
		expect(screen.getByText("tag-vip")).toBeDefined();
		expect(screen.getByText("42 materialized")).toBeDefined();
		expect(screen.getByText("3 opt-out skipped")).toBeDefined();
		expect(screen.getByText("5 duplicates skipped")).toBeDefined();
		expect(screen.getByText("2 invalid skipped")).toBeDefined();
	});

	it("shows template binding name, locale, variable mapping, runtime header image, and routes in the expanded template drilldown", () => {
		renderWorkspace({
			...baseCampaign,
			messageTemplate: "legacy_template_label",
			metadata: {
				templateBinding: {
					templateName: "futura_initial_campaign",
					locale: "it",
					variables: [
						{
							component: "body",
							index: 0,
							source: "contact.first_name",
							fallback: "cliente",
						},
					],
					runtimeComponents: [
						{
							type: "header",
							parameters: [
								{
									type: "image",
									image: { link: "https://example.com/header.jpg" },
								},
							],
						},
					],
				},
				responseRoutes: {
					futura_not_booked: {
						label: "Not booked",
						actions: [
							{ type: "tag_contact", tagLabel: "lead" },
							{ type: "open_conversation" },
						],
					},
					marketing_opt_out: {
						label: "Stop marketing",
						actions: [{ type: "record_opt_out" }],
					},
				},
			},
		});

		expandTemplateDrilldown();

		expect(screen.getByText("futura_initial_campaign")).toBeDefined();
		expect(screen.getByText("Locale: it")).toBeDefined();
		expect(screen.getByText("Body variable 1")).toBeDefined();
		expect(screen.getByText("Source: contact.first_name")).toBeDefined();
		expect(screen.getByText("Fallback: cliente")).toBeDefined();
		expect(screen.getByText("Runtime header image configured")).toBeDefined();
		expect(
			screen.getByText("Response routes: 2 labels / 3 actions"),
		).toBeDefined();
		expect(screen.getByText("Not booked")).toBeDefined();
		expect(screen.getByText("Stop marketing")).toBeDefined();
	});

	it("summarizes segment audience logic and filter fields in the expanded audience drilldown", () => {
		renderWorkspace({
			...baseCampaign,
			audience: "Holiday buyer segment",
			metadata: {
				audienceDefinition: {
					kind: "segment",
					segment: {
						logic: "or",
						filters: [
							{
								field: "tags",
								operator: "contains",
								value: "Futura",
							},
							{
								field: "custom_fields.destination",
								operator: "equals",
								value: "Sardinia",
							},
						],
					},
				},
			},
		});

		expandAudienceDrilldown();

		expect(screen.getByText("Segment audience")).toBeDefined();
		expect(screen.getByText("Logic: OR")).toBeDefined();
		expect(screen.getByText("Filters: 2")).toBeDefined();
		expect(
			screen.getByText("Fields: tags, custom_fields.destination"),
		).toBeDefined();
		expect(screen.getByText("tags contains Futura")).toBeDefined();
		expect(
			screen.getByText("custom_fields.destination equals Sardinia"),
		).toBeDefined();
	});
});

describe("delivery monitor", () => {
	it("uses actual reads over delivered, not accepted, for both analytics and warnings", () => {
		renderWorkspace({
			...baseCampaign,
			status: "running",
			sentCount: 400,
			deliveredCount: 20,
			readCount: 5,
		});
		expect(screen.getByText("5 reads of 20 delivered")).toBeDefined();
		expect(screen.getAllByText("25%").length).toBeGreaterThan(0);
		expect(screen.queryByText(/low read rate detected/i)).toBeNull();
		expect(screen.queryByText(/0 reads/)).toBeNull();
	});

	it("does not report a rate, benchmark or warning for zero deliveries", () => {
		renderWorkspace({ ...baseCampaign, status: "running", sentCount: 20 });
		expect(screen.getByText(/read rate unavailable/i)).toBeDefined();
		expect(
			screen.queryByText(/low read rate detected|read benchmark|0 reads/i),
		).toBeNull();
	});

	it("retains dismissible low read warnings with sufficient deliveries", () => {
		renderWorkspace({
			...baseCampaign,
			id: "low-read",
			status: "completed",
			sentCount: 120,
			deliveredCount: 100,
			readCount: 2,
		});
		expect(screen.getByText(/low read rate detected \(2%\)/i)).toBeDefined();
		fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
		expect(screen.queryByText(/low read rate detected/i)).toBeNull();
	});
});
