import { beforeEach, describe, expect, it, vi } from "vitest";

const requireDeveloperConfigAccessMock = vi.hoisted(() => vi.fn());
const getGbAgentWorkspaceSettingsMock = vi.hoisted(() => vi.fn());
const getSettingsOverviewMock = vi.hoisted(() => vi.fn());
const updateGbAgentWorkspaceSettingsMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireDeveloperConfigAccess: requireDeveloperConfigAccessMock,
}));

vi.mock("@repo/database", () => ({
	getGbAgentWorkspaceSettings: getGbAgentWorkspaceSettingsMock,
	getSettingsOverview: getSettingsOverviewMock,
	updateGbAgentWorkspaceSettings: updateGbAgentWorkspaceSettingsMock,
}));

import { GET, PATCH } from "./route";

const settings = {
	workspaceId: "ws-1",
	enabled: false,
	draftReplyEnabled: true,
	draftWithMeEnabled: false,
	humanReviewPreviewEnabled: false,
	accessMode: "all_members" as const,
	allowedUserIds: [],
	proactiveDraftEnabled: false,
	proactiveDraftDelaySeconds: 10,
	proactiveDraftLabelFilters: [],
	proactiveDraftTriggerMode: "all_inbound" as const,
	proactiveDraftTriggerKeywords: [],
	proactiveDraftAutoSendFirst: false,
	proactiveDraftAutoSendAllInbound: false,
	proactiveDraftAutoSendMaxDepth: 1,
	proactiveDraftSuppressAfterHumanReplyMinutes: 10,
	includeCustomerTravelContext: false,
};

const updatedSettings = {
	...settings,
	enabled: true,
	draftWithMeEnabled: true,
	accessMode: "allowlist" as const,
	allowedUserIds: ["user-a"],
};

const overview = {
	access: {
		members: [
			{
				userId: "user-b",
				email: "beta@example.com",
				displayName: "Beta User",
				role: "admin",
				joinedAt: "2026-05-19T00:00:00.000Z",
				firstName: "Beta",
				lastName: "User",
			},
			{
				userId: "user-a",
				email: "alpha@example.com",
				displayName: "Alpha User",
				role: "member",
				joinedAt: "2026-05-19T00:00:00.000Z",
				firstName: "Alpha",
				lastName: "User",
			},
		],
	},
};

const patchRequest = (body: unknown) =>
	new Request("http://localhost/api/settings/connectors/gb-agent/settings", {
		method: "PATCH",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

describe("/api/settings/connectors/gb-agent/settings", () => {
	beforeEach(() => {
		requireDeveloperConfigAccessMock.mockReset();
		getGbAgentWorkspaceSettingsMock.mockReset();
		getSettingsOverviewMock.mockReset();
		updateGbAgentWorkspaceSettingsMock.mockReset();
	});

	it("maps unauthenticated GET requests", async () => {
		requireDeveloperConfigAccessMock.mockRejectedValue(
			new Error("unauthenticated"),
		);

		const response = await GET();

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "unauthenticated" });
		expect(getGbAgentWorkspaceSettingsMock).not.toHaveBeenCalled();
	});

	it("maps forbidden GET requests", async () => {
		requireDeveloperConfigAccessMock.mockRejectedValue(new Error("forbidden"));

		const response = await GET();

		expect(response.status).toBe(403);
		expect(await response.json()).toEqual({ error: "forbidden" });
		expect(getGbAgentWorkspaceSettingsMock).not.toHaveBeenCalled();
	});

	it("returns defaults and eligible members without unsafe connector fields", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({ workspaceId: "ws-1" });
		getGbAgentWorkspaceSettingsMock.mockResolvedValue(settings);
		getSettingsOverviewMock.mockResolvedValue(overview);

		const response = await GET();

		expect(response.status).toBe(200);
		expect(getGbAgentWorkspaceSettingsMock).toHaveBeenCalledWith("ws-1");
		expect(getSettingsOverviewMock).toHaveBeenCalledWith("ws-1");
		const body = await response.json();
		expect(body).toEqual({
			settings: {
				enabled: false,
				draftReplyEnabled: true,
				draftWithMeEnabled: false,
				humanReviewPreviewEnabled: false,
				accessMode: "all_members",
				allowedUserIds: [],
				proactiveDraftEnabled: false,
				proactiveDraftDelaySeconds: 10,
				proactiveDraftLabelFilters: [],
				proactiveDraftTriggerMode: "all_inbound",
				proactiveDraftTriggerKeywords: [],
				proactiveDraftAutoSendFirst: false,
				proactiveDraftAutoSendAllInbound: false,
				proactiveDraftAutoSendMaxDepth: 1,
				proactiveDraftSuppressAfterHumanReplyMinutes: 10,
				includeCustomerTravelContext: false,
			},
			members: [
				{
					userId: "user-a",
					email: "alpha@example.com",
					displayName: "Alpha User",
					role: "member",
				},
				{
					userId: "user-b",
					email: "beta@example.com",
					displayName: "Beta User",
					role: "admin",
				},
			],
		});
		expect(JSON.stringify(body).toLowerCase()).not.toContain("token");
		expect(JSON.stringify(body).toLowerCase()).not.toContain("secret");
	});

	it("updates settings with the authenticated actor and workspace only", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "actor-1",
			workspaceId: "ws-1",
		});
		getSettingsOverviewMock.mockResolvedValue(overview);
		updateGbAgentWorkspaceSettingsMock.mockResolvedValue(updatedSettings);

		const response = await PATCH(
			patchRequest({
				workspaceId: "attacker-ws",
				userId: "attacker-user",
				enabled: true,
				draftReplyEnabled: true,
				draftWithMeEnabled: true,
				humanReviewPreviewEnabled: false,
				accessMode: "allowlist",
				allowedUserIds: ["user-a"],
			}),
		);

		expect(response.status).toBe(400);
		expect(updateGbAgentWorkspaceSettingsMock).not.toHaveBeenCalled();

		const validResponse = await PATCH(
			patchRequest({
				enabled: true,
				draftReplyEnabled: true,
				draftWithMeEnabled: true,
				humanReviewPreviewEnabled: false,
				accessMode: "allowlist",
				allowedUserIds: ["user-a", "user-a"],
			}),
		);

		expect(validResponse.status).toBe(200);
		expect(updateGbAgentWorkspaceSettingsMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			updatedBy: "actor-1",
			enabled: true,
			draftReplyEnabled: true,
			draftWithMeEnabled: true,
			humanReviewPreviewEnabled: false,
			accessMode: "allowlist",
			allowedUserIds: ["user-a"],
			proactiveDraftEnabled: false,
			proactiveDraftDelaySeconds: 10,
			proactiveDraftLabelFilters: [],
			proactiveDraftTriggerMode: undefined,
			proactiveDraftTriggerKeywords: undefined,
			proactiveDraftAutoSendFirst: undefined,
			proactiveDraftAutoSendAllInbound: undefined,
			proactiveDraftAutoSendMaxDepth: 1,
			proactiveDraftSuppressAfterHumanReplyMinutes: 10,
			// BORD-922: per-workspace generation timeout + retry cap.
			// Zod schema defaults (300s, 3 retries) when not in payload.
			proactiveDraftGenerationTimeoutSeconds: 300,
			proactiveDraftGenerationMaxRetries: 3,
			includeCustomerTravelContext: false,
		});
	});

	it("accepts and persists proactive trigger mode, keywords, and auto-send-first", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "actor-1",
			workspaceId: "ws-1",
		});
		getSettingsOverviewMock.mockResolvedValue(overview);
		updateGbAgentWorkspaceSettingsMock.mockResolvedValue({
			...settings,
			proactiveDraftEnabled: true,
			proactiveDraftTriggerMode: "flow_completion" as const,
			proactiveDraftTriggerKeywords: ["sent"],
			proactiveDraftAutoSendFirst: true,
			proactiveDraftAutoSendAllInbound: true,
			proactiveDraftAutoSendMaxDepth: 2,
			proactiveDraftSuppressAfterHumanReplyMinutes: 30,
			includeCustomerTravelContext: true,
		});

		const response = await PATCH(
			patchRequest({
				enabled: true,
				draftReplyEnabled: true,
				draftWithMeEnabled: false,
				humanReviewPreviewEnabled: false,
				accessMode: "all_members",
				allowedUserIds: [],
				proactiveDraftEnabled: true,
				proactiveDraftDelaySeconds: 5,
				proactiveDraftLabelFilters: ["meta"],
				proactiveDraftTriggerMode: "flow_completion",
				proactiveDraftTriggerKeywords: ["sent"],
				proactiveDraftAutoSendFirst: true,
				proactiveDraftAutoSendAllInbound: true,
				proactiveDraftAutoSendMaxDepth: 2,
				proactiveDraftSuppressAfterHumanReplyMinutes: 30,
				includeCustomerTravelContext: true,
			}),
		);

		expect(response.status).toBe(200);
		expect(updateGbAgentWorkspaceSettingsMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			updatedBy: "actor-1",
			enabled: true,
			draftReplyEnabled: true,
			draftWithMeEnabled: false,
			humanReviewPreviewEnabled: false,
			accessMode: "all_members",
			allowedUserIds: [],
			proactiveDraftEnabled: true,
			proactiveDraftDelaySeconds: 5,
			proactiveDraftLabelFilters: ["meta"],
			proactiveDraftTriggerMode: "flow_completion",
			proactiveDraftTriggerKeywords: ["sent"],
			proactiveDraftAutoSendFirst: true,
			proactiveDraftAutoSendAllInbound: true,
			proactiveDraftAutoSendMaxDepth: 2,
			proactiveDraftSuppressAfterHumanReplyMinutes: 30,
			// BORD-922: the payload does not include the new fields, so the
			// route should pass through the zod defaults (300s, 3 retries).
			proactiveDraftGenerationTimeoutSeconds: 300,
			proactiveDraftGenerationMaxRetries: 3,
			includeCustomerTravelContext: true,
		});
		const body = await response.json();
		expect(body.settings.proactiveDraftTriggerMode).toBe("flow_completion");
		expect(body.settings.proactiveDraftTriggerKeywords).toEqual(["sent"]);
		expect(body.settings.proactiveDraftAutoSendFirst).toBe(true);
		expect(body.settings.proactiveDraftAutoSendMaxDepth).toBe(2);
	});

	it("returns proactive trigger fields on GET", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({ workspaceId: "ws-1" });
		getGbAgentWorkspaceSettingsMock.mockResolvedValue({
			...settings,
			proactiveDraftTriggerMode: "flow_completion" as const,
			proactiveDraftTriggerKeywords: ["sent", "inviato"],
			proactiveDraftAutoSendFirst: true,
			proactiveDraftAutoSendAllInbound: true,
			proactiveDraftAutoSendMaxDepth: 3,
		});
		getSettingsOverviewMock.mockResolvedValue(overview);

		const response = await GET();

		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.settings.proactiveDraftTriggerMode).toBe("flow_completion");
		expect(body.settings.proactiveDraftTriggerKeywords).toEqual([
			"sent",
			"inviato",
		]);
		expect(body.settings.proactiveDraftAutoSendFirst).toBe(true);
		expect(body.settings.proactiveDraftAutoSendMaxDepth).toBe(3);
	});

	it("rejects invalid trigger modes and oversized keyword lists", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "actor-1",
			workspaceId: "ws-1",
		});
		getSettingsOverviewMock.mockResolvedValue(overview);

		const basePayload = {
			enabled: true,
			draftReplyEnabled: true,
			draftWithMeEnabled: false,
			humanReviewPreviewEnabled: false,
			accessMode: "all_members",
			allowedUserIds: [],
		};

		for (const body of [
			{ ...basePayload, proactiveDraftTriggerMode: "unknown_mode" },
			{ ...basePayload, proactiveDraftAutoSendMaxDepth: 26 },
			{
				...basePayload,
				proactiveDraftTriggerKeywords: Array.from(
					{ length: 21 },
					(_, index) => `keyword-${index}`,
				),
			},
		]) {
			const response = await PATCH(patchRequest(body));
			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({ error: "invalid_payload" });
		}

		expect(updateGbAgentWorkspaceSettingsMock).not.toHaveBeenCalled();
	});

	it("rejects invalid payloads, too many users, unknown access modes, and non-members", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "actor-1",
			workspaceId: "ws-1",
		});
		getSettingsOverviewMock.mockResolvedValue(overview);

		for (const body of [
			{ enabled: true },
			{
				enabled: true,
				draftReplyEnabled: true,
				draftWithMeEnabled: false,
				humanReviewPreviewEnabled: false,
				accessMode: "unknown",
				allowedUserIds: [],
			},
			{
				enabled: true,
				draftReplyEnabled: true,
				draftWithMeEnabled: false,
				humanReviewPreviewEnabled: false,
				accessMode: "allowlist",
				allowedUserIds: Array.from(
					{ length: 201 },
					(_, index) => `user-${index}`,
				),
			},
			{
				enabled: true,
				draftReplyEnabled: true,
				draftWithMeEnabled: false,
				humanReviewPreviewEnabled: false,
				accessMode: "allowlist",
				allowedUserIds: ["not-a-member"],
			},
		]) {
			const response = await PATCH(patchRequest(body));
			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({ error: "invalid_payload" });
		}

		expect(updateGbAgentWorkspaceSettingsMock).not.toHaveBeenCalled();
	});
});
