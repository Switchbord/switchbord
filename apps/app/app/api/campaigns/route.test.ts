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

vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));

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

const selectionToken = "a".repeat(64);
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

	it.each([
		{ excludeTagIds: ["other"], audienceDefinition: { kind: "all" } },
		{
			audienceDefinition: { kind: "all" },
			launchSafety: { excludeTagIds: ["other"] },
		},
		{ audienceDefinition: { kind: "all", excludeTagIds: ["other"] } },
		{ audienceDefinition: { kind: "all", tagIds: ["selected"] } },
		{ audienceDefinition: { kind: "tags", tagLabels: ["Recycled"] } },
		{ audienceDefinition: { kind: "tags", tagIds: [] } },
		{
			audienceDefinition: {
				kind: "segment",
				segment: { logic: "or", filters: [] },
			},
		},
		...[
			{ field: "name", operator: "equals", value: "Ada", negate: true },
			{ field: "tags", operator: "in", value: ["Recycled"] },
			{ field: "tag_ids", operator: "in", value: [] },
		].map((filter) => ({
			audienceDefinition: {
				kind: "segment",
				segment: { logic: "and", filters: [filter] },
			},
		})),
	])("does not widen the audience before saving: %j", async (input) => {
		const result = await POST(
			request({ name: "Draft", templateId: "t1", ...input }),
		);
		expect(result.status).toBe(400);
		expect(createCampaignMock).not.toHaveBeenCalled();
		expect(verifyWorkspaceImageHeaderLinksMock).not.toHaveBeenCalled();
	});
	it("retains immutable tag ids inside a combined segment", async () => {
		const audienceDefinition = {
			kind: "segment",
			segment: {
				logic: "and",
				filters: [
					{ field: "tag_ids", operator: "in", value: ["selected"] },
					{ field: "name", operator: "starts_with", value: "A" },
				],
			},
		};
		const result = await POST(
			request({ name: "Draft", templateId: "t1", audienceDefinition }),
		);
		expect(result.status).toBe(201);
		expect(createCampaignMock).toHaveBeenCalledWith(
			expect.objectContaining({
				metadata: expect.objectContaining({ audienceDefinition }),
			}),
		);
	});
	it("binds the session workspace and chosen sender, preserving labels and requiring full render checks", async () => {
		const response = await POST(
			request({
				workspaceId: "another-workspace",
				channelId: "second-sender",
				selectionToken,
				name: "Futura initial campaign",
				templateId: "template-1",
				audience: "Futura tagged contacts",
				scheduledAt: null,
				sendStartAt: null,
				...v1Metadata,
				launchConversationLabels: ["campaign", " Wave 2 "],
				launchSafety: {
					...v1Metadata.launchSafety,
					requireSafetyPreflight: true,
					requireRenderedBodySanityCheck: false,
				},
			}),
		);

		expect(response.status).toBe(201);
		expect(createCampaignMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			channelId: "second-sender",
			selectionToken,
			name: "Futura initial campaign",
			templateId: "template-1",
			audience: "Futura tagged contacts",
			sendStartAt: null,
			metadata: {
				...v1Metadata,
				launchConversationLabels: ["campaign", "Wave 2"],
				launchSafety: {
					...v1Metadata.launchSafety,
					requireSafetyPreflight: true,
					requireRenderedBodySanityCheck: true,
				},
			},
		});
	});

	it.each([
		"scheduledAt",
		"sendStartAt",
		"send_start_at",
	])("rejects %s on draft creation without writing", async (field) => {
		const response = await POST(
			request({
				name: "Not a schedule",
				templateId: "template-1",
				[field]: "2026-04-28T10:00:00.000Z",
			}),
		);
		expect(response.status).toBe(400);
		expect(createCampaignMock).not.toHaveBeenCalled();
	});

	it.each([
		{ channelId: "   " },
		{ channelId: "sender", templateBinding: v1Metadata.templateBinding },
		{ channelId: "sender", selectionToken: "   " },
		{ selectionToken },
		{ templateId: null },
		{ templateBinding: { templateId: "template-2", locale: "it" } },
		{ launchConversationLabels: [" "] },
		{ launchConversationLabels: Array(11).fill("label") },
	])("rejects an invalid draft %j", async (invalid) => {
		const response = await POST(
			request({
				name: "Invalid draft",
				templateId: "template-1",
				...invalid,
			}),
		);
		expect(response.status).toBe(400);
		expect(createCampaignMock).not.toHaveBeenCalled();
	});

	it.each([
		["unauthenticated", 401],
		["forbidden", 403],
	] as const)("denies %s before asset or database access", async (error, status) => {
		requireSettingsAccessMock.mockRejectedValueOnce(new Error(error));
		const response = await POST(
			request({ name: "Draft", templateId: "template-1" }),
		);
		expect(response.status).toBe(status);
		expect(verifyWorkspaceImageHeaderLinksMock).not.toHaveBeenCalled();
		expect(createCampaignMock).not.toHaveBeenCalled();
	});

	it.each([
		{ type: "header", parameters: [null] },
		{
			type: "header",
			parameters: [{ type: "image", image: { id: "media-id" } }],
		},
		{
			type: "header",
			parameters: [
				{
					type: "image",
					image: { link: "https://example.test/x", id: "media-id" },
				},
			],
		},
		{
			type: "header",
			parameters: [
				{ type: "video", video: { link: "https://example.test/x" } },
			],
		},
		{ type: "body", parameters: [{ type: "text", text: "override" }] },
		{ type: "button", sub_type: "url", index: 0, parameters: [] },
		{
			type: "button",
			sub_type: "quick_reply",
			index: "0",
			parameters: [{ type: "payload", payload: "positive_update" }],
		},
		{
			type: "button",
			sub_type: "quick_reply",
			index: 0,
			parameters: [
				{
					type: "payload",
					payload: "positive_update",
					image: { id: "media-id" },
				},
			],
		},
	])("rejects malformed or out-of-band runtime components: %j", async (component) => {
		const response = await POST(
			request({
				name: "Invalid runtime",
				templateId: "template-1",
				templateBinding: {
					...v1Metadata.templateBinding,
					runtimeComponents: [component],
				},
			}),
		);
		expect(response.status).toBe(400);
		expect(createCampaignMock).not.toHaveBeenCalled();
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
			audience: "tags",
			sendStartAt: null,
			metadata: v1Metadata,
		});
	});

	it("accepts a binding id without the legacy column, defaults to strict rendering, and never accepts a materialization receipt", async () => {
		const response = await POST(
			request({
				name: "New draft",
				channelId: "b",
				selectionToken,
				templateBinding: { templateId: "t1", locale: "it" },
				materialization: {
					materializedCount: 9,
					skippedOptOutCount: 0,
					duplicateCount: 0,
					materializedAt: "2026-04-27T07:00:00.000Z",
				},
			}),
		);
		expect(response.status).toBe(201);
		expect(createCampaignMock).toHaveBeenCalledWith(
			expect.objectContaining({
				templateId: "t1",
				channelId: "b",
				selectionToken,
				audience: "unspecified",
				metadata: {
					templateBinding: { templateId: "t1", locale: "it", variables: [] },
					launchSafety: { requireRenderedBodySanityCheck: true },
				},
			}),
		);
	});

	it.each([
		["campaign_sender_unavailable", 409, "campaign_sender_unavailable"],
		["campaign_selection_stale", 409, "campaign_selection_stale"],
		["campaign_template_unavailable", 409, "campaign_template_unavailable"],
		[
			"campaign_template_components_invalid",
			409,
			"campaign_template_components_invalid",
		],
		["internal database details", 500, "campaign_create_failed"],
	] as const)("reports %s without internal details", async (error, status, code) => {
		createCampaignMock.mockRejectedValueOnce(new Error(error));
		const response = await POST(request({ name: "Draft", templateId: "t1" }));
		expect(response.status).toBe(status);
		expect(await response.json()).toEqual({ error: code });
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
	it("does not credit a client-supplied image verification when no runtimeComponents are present", async () => {
		const response = await POST(
			request({
				name: "No header campaign",
				verifiedHeaderImage: {
					workspaceId: "ws-1",
					link: "https://example.test/forged",
				},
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
		expect(createCampaignMock).toHaveBeenCalledWith(
			expect.objectContaining({ verifiedHeaderImage: undefined }),
		);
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
			verifiedHeaderImage?: { workspaceId: string; link: string };
			metadata?: { templateBinding?: { runtimeComponents?: unknown } };
		};
		expect(call?.verifiedHeaderImage).toEqual({
			workspaceId: "ws-1",
			link: runtimeComponents[0]?.parameters[0]?.image.link,
		});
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
