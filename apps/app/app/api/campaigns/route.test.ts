import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const createCampaignMock = vi.hoisted(() => vi.fn());
const launchCampaignMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireSettingsAccess: requireSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	createCampaign: createCampaignMock,
	launchCampaign: launchCampaignMock,
}));

import { POST } from "./route";

const request = (body: unknown) =>
	new Request("http://localhost/api/campaigns", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

const v1Metadata = {
	audienceDefinition: {
		kind: "tags",
		tagIds: ["tag-vip"],
		tagLabels: ["Futura"],
		snapshotAt: "2026-04-27T07:00:00.000Z",
	},
	templateBinding: {
		templateName: "futura_initial_campaign",
		locale: "it",
		variables: [
			{
				component: "body",
				index: 0,
				source: "contact.name",
				fallback: "cliente",
			},
		],
	},
	responseRoutes: {
		futura_not_booked: {
			label: "Non ho ancora prenotato",
			actions: [{ type: "open_conversation" }],
		},
		futura_already_booked: {
			label: "Ho già prenotato",
			actions: [{ type: "tag_contact", tagLabel: "futura_already_booked" }],
		},
		marketing_opt_out: {
			label: "Stop marketing",
			actions: [{ type: "record_opt_out" }],
		},
	},
	launchSafety: {
		requireDryRun: true,
		maxRecipients: 500,
		requireOptOutFooter: true,
	},
};

describe("POST /api/campaigns", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		createCampaignMock.mockReset();
		launchCampaignMock.mockReset();
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "user-1",
		});
		createCampaignMock.mockResolvedValue({ id: "campaign-1" });
		launchCampaignMock.mockResolvedValue({
			id: "campaign-1",
			status: "running",
		});
	});

	it("passes through v1 metadata fields into campaign metadata", async () => {
		const response = await POST(
			request({
				name: "Futura initial campaign",
				templateId: "template-1",
				audience: "Futura tagged contacts",
				scheduledAt: "2026-04-28T10:00:00.000Z",
				...v1Metadata,
			}),
		);

		expect(response.status).toBe(201);
		expect(createCampaignMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			name: "Futura initial campaign",
			templateId: "template-1",
			audience: "Futura tagged contacts",
			sendStartAt: "2026-04-28T10:00:00.000Z",
			metadata: v1Metadata,
		});
		expect(launchCampaignMock).not.toHaveBeenCalled();
	});

	it("keeps v1 metadata campaigns as drafts until explicit launch orchestration", async () => {
		const response = await POST(
			request({
				name: "Futura draft campaign",
				templateId: "template-1",
				...v1Metadata,
			}),
		);

		expect(response.status).toBe(201);
		expect(createCampaignMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			name: "Futura draft campaign",
			templateId: "template-1",
			audience: "all",
			sendStartAt: null,
			metadata: v1Metadata,
		});
		expect(launchCampaignMock).not.toHaveBeenCalled();
	});

	it("preserves backwards-compatible campaign create payloads", async () => {
		const response = await POST(
			request({
				name: "Legacy campaign",
				templateId: "template-legacy",
				audience: "all",
			}),
		);

		expect(response.status).toBe(201);
		expect(createCampaignMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			name: "Legacy campaign",
			templateId: "template-legacy",
			audience: "all",
			sendStartAt: null,
			metadata: undefined,
		});
		expect(launchCampaignMock).toHaveBeenCalledWith("campaign-1", "ws-1");
	});

	it("rejects invalid response route button ids before creating a campaign", async () => {
		const response = await POST(
			request({
				name: "Bad campaign",
				responseRoutes: {
					"not booked": {
						label: "Invalid button id",
						actions: [{ type: "open_conversation" }],
					},
				},
			}),
		);

		expect(response.status).toBe(400);
		expect(createCampaignMock).not.toHaveBeenCalled();
	});

	it("rejects typoed Futura response route ids before creating a campaign", async () => {
		const response = await POST(
			request({
				name: "Bad Futura campaign",
				responseRoutes: {
					futura_notbooked: {
						label: "Typo button id",
						actions: [{ type: "open_conversation" }],
					},
				},
			}),
		);

		expect(response.status).toBe(400);
		expect(createCampaignMock).not.toHaveBeenCalled();
	});
});
