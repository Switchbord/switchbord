import { beforeEach, describe, expect, it, vi } from "vitest";

const requireDeveloperConfigAccessMock = vi.hoisted(() => vi.fn());
const getSettingsOverviewMock = vi.hoisted(() => vi.fn());
const updateDeveloperIntegrationsMock = vi.hoisted(() => vi.fn());
const updateWorkspaceSecretsMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireDeveloperConfigAccess: requireDeveloperConfigAccessMock,
}));

vi.mock("@repo/database", () => ({
	getSettingsOverview: getSettingsOverviewMock,
	updateDeveloperIntegrations: updateDeveloperIntegrationsMock,
	updateWorkspaceSecrets: updateWorkspaceSecretsMock,
}));

import { GET, POST } from "./route";

const existingCrmIntegration = {
	id: "twenty-crm",
	name: "Twenty CRM",
	category: "crm" as const,
	status: "configured" as const,
	enabled: true,
	endpointUrl: "https://crm.example.com/webhook",
	notes: "Existing CRM connector",
};

const configuredOverview = {
	developer: {
		integrations: [
			existingCrmIntegration,
			{
				id: "wildix-click-to-call",
				name: "Wildix click-to-call",
				category: "support",
				status: "configured",
				enabled: true,
				endpointUrl: "https://gbhotels.wildixin.com",
				notes:
					"Enables one-click Wildix phone calls from visible inbox phone numbers.",
			},
		],
		credentials: [
			{
				id: "wildix-wms-token",
				configured: true,
				maskedValue: "••••mws",
				validationStatus: "unknown",
			},
		],
	},
};

const request = (
	body: unknown,
	url = "http://localhost/api/settings/connectors/wildix",
) =>
	new Request(url, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

describe("/api/settings/connectors/wildix", () => {
	beforeEach(() => {
		requireDeveloperConfigAccessMock.mockReset();
		getSettingsOverviewMock.mockReset();
		updateDeveloperIntegrationsMock.mockReset();
		updateWorkspaceSecretsMock.mockReset();
	});

	it("returns Wildix connector metadata without exposing the WMS token", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({ workspaceId: "ws-1" });
		getSettingsOverviewMock.mockResolvedValue(configuredOverview);

		const response = await GET(
			new Request("http://localhost/api/settings/connectors/wildix"),
		);

		expect(getSettingsOverviewMock).toHaveBeenCalledWith("ws-1");
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body).toEqual({
			connector: {
				id: "wildix-click-to-call",
				name: "Wildix click-to-call",
				enabled: true,
				status: "configured",
				wmsDomain: "https://gbhotels.wildixin.com",
				tokenConfigured: true,
				maskedToken: "••••mws",
				validationStatus: "unknown",
			},
		});
		expect(JSON.stringify(body).toLowerCase()).not.toContain("access_mws");
	});

	it("rejects credentials passed to GET in URL query parameters", async () => {
		const url = new URL("http://localhost/api/settings/connectors/wildix");
		url.searchParams.set("api_token", "x");

		const response = await GET(new Request(url.toString()));

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "query_credentials_rejected",
		});
		expect(requireDeveloperConfigAccessMock).not.toHaveBeenCalled();
		expect(getSettingsOverviewMock).not.toHaveBeenCalled();
	});

	it("persists normalized domain metadata separately from the workspace WMS token", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		getSettingsOverviewMock.mockResolvedValue({
			developer: {
				integrations: [existingCrmIntegration],
				credentials: [],
			},
		});
		updateWorkspaceSecretsMock.mockResolvedValue(configuredOverview);
		updateDeveloperIntegrationsMock.mockResolvedValue(configuredOverview);

		const response = await POST(
			request({
				enabled: true,
				wmsDomain: "gbhotels",
				wmsToken: "test-wms-token",
			}),
		);

		expect(updateWorkspaceSecretsMock).toHaveBeenCalledWith({
			actorUserId: "user-1",
			workspaceId: "ws-1",
			secrets: [
				{
					kind: "wildix-wms-token",
					value: "test-wms-token",
				},
			],
		});
		expect(updateDeveloperIntegrationsMock).toHaveBeenCalledWith(
			[
				existingCrmIntegration,
				{
					id: "wildix-click-to-call",
					name: "Wildix click-to-call",
					category: "support",
					status: "configured",
					enabled: true,
					endpointUrl: "https://gbhotels.wildixin.com",
					notes:
						"Enables one-click Wildix phone calls from visible inbox phone numbers.",
				},
			],
			"ws-1",
		);
		expect(response.status).toBe(200);
		const payload = await response.json();
		expect(JSON.stringify(payload)).not.toContain("test-wms-token");
	});

	it("rejects enabling click-to-call without both domain and token", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		getSettingsOverviewMock.mockResolvedValue({
			developer: { integrations: [], credentials: [] },
		});

		const response = await POST(
			request({ enabled: true, wmsDomain: "gbhotels" }),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "wildix_config_incomplete",
		});
		expect(updateWorkspaceSecretsMock).not.toHaveBeenCalled();
		expect(updateDeveloperIntegrationsMock).not.toHaveBeenCalled();
	});

	it("rejects credentials passed in URL query parameters", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		const url = new URL("http://localhost/api/settings/connectors/wildix");
		url.searchParams.set("token", "x");

		const response = await POST(
			request({ enabled: false, wmsDomain: "" }, url.toString()),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "query_credentials_rejected",
		});
		expect(updateWorkspaceSecretsMock).not.toHaveBeenCalled();
		expect(updateDeveloperIntegrationsMock).not.toHaveBeenCalled();
	});
});
