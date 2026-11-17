import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const createCampaignMock = vi.hoisted(() => vi.fn());
const verifyWorkspaceImageHeaderLinksMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireSettingsAccess: requireSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	createCampaign: createCampaignMock,
}));

vi.mock("@/lib/template-image-header-verification", () => ({
	verifyWorkspaceImageHeaderLinks: verifyWorkspaceImageHeaderLinksMock,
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
		verifyWorkspaceImageHeaderLinksMock.mockReset();
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "user-1",
		});
		createCampaignMock.mockResolvedValue({ id: "campaign-1" });
		verifyWorkspaceImageHeaderLinksMock.mockResolvedValue(undefined);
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
	});

	it("creates backwards-compatible campaign payloads as safe drafts", async () => {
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

	// BORD-622: image-header verification on campaign create
	it("does not invoke header verification when no runtimeComponents are present", async () => {
		const response = await POST(
			request({
				name: "No header campaign",
				templateId: "template-1",
				...v1Metadata,
			}),
		);

		expect(response.status).toBe(201);
		expect(verifyWorkspaceImageHeaderLinksMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			components: undefined,
			appOrigin: expect.any(String),
		});
		expect(createCampaignMock).toHaveBeenCalled();
	});

	it("forwards runtimeComponents to the workspace asset verifier and persists them on success", async () => {
		const runtimeComponents = [
			{
				type: "header",
				parameters: [
					{
						type: "image",
						image: {
							link: "https://example.supabase.co/storage/v1/object/public/workspace-assets/ws-1/hero.png",
						},
					},
				],
			},
		];
		const response = await POST(
			request({
				name: "Image header campaign",
				templateId: "template-image",
				...v1Metadata,
				templateBinding: {
					...v1Metadata.templateBinding,
					runtimeComponents,
				},
			}),
		);

		expect(response.status).toBe(201);
		expect(verifyWorkspaceImageHeaderLinksMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			components: runtimeComponents,
			appOrigin: expect.any(String),
		});
		const call = createCampaignMock.mock.calls[0]?.[0] as {
			metadata?: { templateBinding?: { runtimeComponents?: unknown } };
		};
		expect(call?.metadata?.templateBinding?.runtimeComponents).toEqual(
			runtimeComponents,
		);
	});

	it("returns 400 image_header_asset_not_found when the link is unknown", async () => {
		verifyWorkspaceImageHeaderLinksMock.mockRejectedValueOnce(
			new Error("image_header_asset_not_found"),
		);
		const response = await POST(
			request({
				name: "Bad header campaign",
				templateId: "template-image",
				...v1Metadata,
				templateBinding: {
					...v1Metadata.templateBinding,
					runtimeComponents: [
						{
							type: "header",
							parameters: [
								{
									type: "image",
									image: { link: "https://evil.example/x.png" },
								},
							],
						},
					],
				},
			}),
		);

		expect(response.status).toBe(400);
		const body = (await response.json()) as { error: string; hint?: string };
		expect(body.error).toBe("image_header_asset_not_found");
		expect(body.hint).toMatch(/asset library/i);
		expect(createCampaignMock).not.toHaveBeenCalled();
	});

	it("returns 400 unsupported_image_header_mime when the asset is not JPEG or PNG", async () => {
		verifyWorkspaceImageHeaderLinksMock.mockRejectedValueOnce(
			new Error("unsupported_image_header_mime"),
		);
		const response = await POST(
			request({
				name: "GIF header campaign",
				templateId: "template-image",
				...v1Metadata,
				templateBinding: {
					...v1Metadata.templateBinding,
					runtimeComponents: [
						{
							type: "header",
							parameters: [
								{
									type: "image",
									image: {
										link: "https://example.supabase.co/storage/v1/object/public/workspace-assets/ws-1/hero.gif",
									},
								},
							],
						},
					],
				},
			}),
		);

		expect(response.status).toBe(400);
		const body = (await response.json()) as { error: string; hint?: string };
		expect(body.error).toBe("unsupported_image_header_mime");
		expect(body.hint).toMatch(/JPEG or PNG/);
		expect(createCampaignMock).not.toHaveBeenCalled();
	});
});
