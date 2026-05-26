import { beforeEach, describe, expect, it, vi } from "vitest";

const requireDeveloperConfigAccessMock = vi.hoisted(() => vi.fn());
const getSettingsOverviewMock = vi.hoisted(() => vi.fn());
const updateDeveloperIntegrationsMock = vi.hoisted(() => vi.fn());
const updateWorkspaceSecretsMock = vi.hoisted(() => vi.fn());
const readWorkspaceSecretMock = vi.hoisted(() => vi.fn());
const dnsLookupMock = vi.hoisted(() => vi.fn());

vi.mock("node:dns/promises", () => ({
	default: { lookup: dnsLookupMock },
	lookup: dnsLookupMock,
}));

vi.mock("@/lib/settings-auth", () => ({
	requireDeveloperConfigAccess: requireDeveloperConfigAccessMock,
}));

vi.mock("@repo/database", () => ({
	getSettingsOverview: getSettingsOverviewMock,
	readWorkspaceSecret: readWorkspaceSecretMock,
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
				id: "gb-customer-agent",
				name: "GB customer agent",
				category: "support",
				status: "configured",
				enabled: true,
				endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
				notes: "Draft-only external agent connector",
			},
		],
		credentials: [
			{
				id: "gb-agent-tool-surface-token",
				configured: true,
				maskedValue: "••••face",
				validationStatus: "unknown",
			},
		],
	},
};

const request = (body: unknown) =>
	new Request("http://localhost/api/settings/connectors/gb-agent", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
	});

const endpointWithQuery = (key: string) => {
	const url = new URL("https://gb-agent.example.com/api/agent/draft-run");
	url.searchParams.set(key, "x");
	return url.toString();
};

const endpointWithUserInfo = () => {
	const url = new URL("https://gb-agent.example.com/api/agent/draft-run");
	url.username = "u";
	url.password = "p";
	return url.toString();
};

const endpointWithHash = (key: string) => {
	const url = new URL("https://gb-agent.example.com/api/agent/draft-run");
	url.hash = `${key}=x`;
	return url.toString();
};

const endpointWithPath = (path: string) => {
	const url = new URL("https://gb-agent.example.com/api/agent/draft-run");
	url.pathname = path;
	return url.toString();
};

describe("/api/settings/connectors/gb-agent", () => {
	beforeEach(() => {
		requireDeveloperConfigAccessMock.mockReset();
		getSettingsOverviewMock.mockReset();
		updateDeveloperIntegrationsMock.mockReset();
		updateWorkspaceSecretsMock.mockReset();
		readWorkspaceSecretMock.mockReset();
		dnsLookupMock.mockReset();
		dnsLookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
		vi.unstubAllGlobals();
	});

	it("returns configured gb-agent connector metadata without exposing the token", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({ workspaceId: "ws-1" });
		getSettingsOverviewMock.mockResolvedValue(configuredOverview);

		const response = await GET();

		expect(getSettingsOverviewMock).toHaveBeenCalledWith("ws-1");
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body).toEqual({
			connector: {
				id: "gb-customer-agent",
				name: "GB customer agent",
				enabled: true,
				status: "configured",
				endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
				notes: "Draft-only external agent connector",
				tokenConfigured: true,
				maskedToken: "••••face",
				validationStatus: "unknown",
			},
		});
		const serialized = JSON.stringify(body).toLowerCase();
		expect(serialized).not.toContain("bearer");
		expect(serialized).not.toContain("secret");
	});

	it("persists endpoint metadata separately from the workspace secret token", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		updateWorkspaceSecretsMock.mockResolvedValue(configuredOverview);
		updateDeveloperIntegrationsMock.mockResolvedValue(configuredOverview);

		const response = await POST(
			request({
				enabled: true,
				endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
				bearerToken: "sb_live_connector_token",
			}),
		);

		expect(updateWorkspaceSecretsMock).toHaveBeenCalledWith({
			actorUserId: "user-1",
			workspaceId: "ws-1",
			secrets: [
				{
					kind: "gb-agent-tool-surface-token",
					value: "sb_live_connector_token",
				},
			],
		});
		expect(updateDeveloperIntegrationsMock).toHaveBeenCalledWith(
			[
				existingCrmIntegration,
				{
					id: "gb-customer-agent",
					name: "GB customer agent",
					category: "support",
					status: "configured",
					enabled: true,
					endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
					notes: "Draft-only external agent connector",
				},
			],
			"ws-1",
		);
		expect(response.status).toBe(200);
		const payload = await response.json();
		expect(JSON.stringify(payload)).not.toContain("sb_live_connector_token");
		expect(payload.connector.tokenConfigured).toBe(true);
	});

	it("rejects connector tokens passed in URL query parameters", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});

		const url = new URL("http://localhost/api/settings/connectors/gb-agent");
		url.searchParams.set("token", "x");

		const response = await POST(
			new Request(url, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					enabled: true,
					endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
				}),
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({
			error: "query_credentials_rejected",
		});
		expect(updateWorkspaceSecretsMock).not.toHaveBeenCalled();
		expect(updateDeveloperIntegrationsMock).not.toHaveBeenCalled();
	});

	it("rejects non-HTTPS endpoints before persisting anything", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});

		const response = await POST(
			request({
				enabled: true,
				endpointUrl: "http://gb-agent.example.com/api/agent/draft-run",
				bearerToken: "sb_live_connector_token",
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "invalid_payload" });
		expect(updateWorkspaceSecretsMock).not.toHaveBeenCalled();
		expect(updateDeveloperIntegrationsMock).not.toHaveBeenCalled();
	});

	it("rejects credential-bearing endpoint URLs before persisting anything", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});

		for (const endpointUrl of [
			endpointWithUserInfo(),
			endpointWithQuery("foo"),
			endpointWithQuery("Token"),
			endpointWithQuery("authorization"),
			endpointWithQuery("client_secret"),
			endpointWithQuery("privateKey"),
			endpointWithHash("token"),
			"https://[::1]/api/agent/draft-run",
			"https://[fc00::1]/api/agent/draft-run",
			"https://[64:ff9b::a00:1]/api/agent/draft-run",
			"https://[2002:0a00:1::]/api/agent/draft-run",
			"https://[100::1]/api/agent/draft-run",
			"https://[2001::1]/api/agent/draft-run",
			"https://[fec0::1]/api/agent/draft-run",
			"https://[4000::1]/api/agent/draft-run",
			"https://[3fff::1]/api/agent/draft-run",
		] as const) {
			const response = await POST(
				request({
					enabled: true,
					endpointUrl,
					bearerToken: "sb_live_connector_token",
				}),
			);
			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({ error: "invalid_payload" });
		}
		expect(updateWorkspaceSecretsMock).not.toHaveBeenCalled();
		expect(updateDeveloperIntegrationsMock).not.toHaveBeenCalled();
	});

	it("rejects non-draft-run endpoint paths before persisting anything", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});

		for (const endpointUrl of [
			"https://gb-agent.example.com/",
			endpointWithPath("/api/healthz"),
			endpointWithPath("/api/agent/draft-run/"),
		] as const) {
			const response = await POST(
				request({
					enabled: true,
					endpointUrl,
					bearerToken: "sb_live_connector_token",
				}),
			);
			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({ error: "invalid_payload" });
		}
		expect(updateWorkspaceSecretsMock).not.toHaveBeenCalled();
		expect(updateDeveloperIntegrationsMock).not.toHaveBeenCalled();
	});

	it("rejects localhost, reserved, and private network endpoints before sending bearer tokens", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		const fetchMock = vi.fn();
		vi.stubGlobal("fetch", fetchMock);

		for (const [address, endpointUrl] of [
			["127.0.0.1", "https://localhost/api/agent/draft-run"],
			["10.0.0.4", "https://gb-agent.example.com/api/agent/draft-run"],
			["169.254.1.2", "https://gb-agent.example.com/api/agent/draft-run"],
			["198.18.0.1", "https://gb-agent.example.com/api/agent/draft-run"],
			["203.0.113.10", "https://gb-agent.example.com/api/agent/draft-run"],
			["64:ff9b::a00:1", "https://gb-agent.example.com/api/agent/draft-run"],
			["2002:0a00:1::", "https://gb-agent.example.com/api/agent/draft-run"],
			["100::1", "https://gb-agent.example.com/api/agent/draft-run"],
			["2001::1", "https://gb-agent.example.com/api/agent/draft-run"],
			["fec0::1", "https://gb-agent.example.com/api/agent/draft-run"],
			["4000::1", "https://gb-agent.example.com/api/agent/draft-run"],
			["3fff::1", "https://gb-agent.example.com/api/agent/draft-run"],
		] as const) {
			dnsLookupMock.mockResolvedValue([
				{ address, family: address.includes(":") ? 6 : 4 },
			]);
			const response = await POST(
				request({
					testConnection: true,
					enabled: true,
					endpointUrl,
					bearerToken: "sb_live_connector_token",
				}),
			);
			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({ error: "invalid_payload" });
		}
		expect(fetchMock).not.toHaveBeenCalled();
		expect(updateWorkspaceSecretsMock).not.toHaveBeenCalled();
	});

	it("maps auth failures and does not write connector settings", async () => {
		requireDeveloperConfigAccessMock.mockRejectedValueOnce(
			new Error("unauthenticated"),
		);

		const response = await POST(
			request({
				enabled: true,
				endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
				bearerToken: "sb_live_connector_token",
			}),
		);

		expect(response.status).toBe(401);
		expect(await response.json()).toEqual({ error: "unauthenticated" });
		expect(updateWorkspaceSecretsMock).not.toHaveBeenCalled();
		expect(updateDeveloperIntegrationsMock).not.toHaveBeenCalled();
	});

	it("tests the configured endpoint with Authorization bearer header and redacts provider response", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		getSettingsOverviewMock.mockResolvedValue(configuredOverview);
		updateDeveloperIntegrationsMock.mockResolvedValue(configuredOverview);
		readWorkspaceSecretMock.mockResolvedValue("sb_live_connector_token");
		const fetchMock = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({
				status: "ok",
				capabilities: ["draft_run"],
				secretEcho: "sb_live_connector_token",
			}),
		});
		vi.stubGlobal("fetch", fetchMock);

		const response = await POST(
			request({
				testConnection: true,
				enabled: true,
				endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
			}),
		);

		expect(fetchMock).toHaveBeenCalledWith(
			"https://gb-agent.example.com/api/agent/draft-run",
			expect.objectContaining({
				headers: expect.objectContaining({
					Authorization: "Bearer sb_live_connector_token",
				}),
				method: "GET",
				redirect: "manual",
			}),
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			connector: expect.objectContaining({ tokenConfigured: true }),
			test: {
				ok: true,
				status: 200,
				capabilitiesCount: 1,
			},
		});
	});

	it("treats endpoints without draft-run capabilities as a failed connection test", async () => {
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		getSettingsOverviewMock.mockResolvedValue(configuredOverview);
		updateDeveloperIntegrationsMock.mockResolvedValue(configuredOverview);
		readWorkspaceSecretMock.mockResolvedValue("sb_live_connector_token");
		vi.stubGlobal(
			"fetch",
			vi.fn().mockResolvedValue({
				ok: true,
				status: 200,
				json: async () => ({ status: "ok", capabilities: [] }),
			}),
		);

		const response = await POST(
			request({
				testConnection: true,
				enabled: true,
				endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
			}),
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			connector: expect.objectContaining({ tokenConfigured: true }),
			test: {
				ok: false,
				status: 200,
				capabilitiesCount: 0,
				error: "missing_draft_run_capability",
			},
		});
	});
});
