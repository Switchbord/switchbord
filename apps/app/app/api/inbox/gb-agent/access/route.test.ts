import { auth } from "@repo/auth/server";
import { getGbAgentAccessDecision, getSettingsOverview } from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";
import { GET } from "./route";

vi.mock("@repo/auth/server", () => ({ auth: vi.fn() }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	getGbAgentAccessDecision: vi.fn(),
	getSettingsOverview: vi.fn(),
}));

const authMock = vi.mocked(auth);
const resolveAccessMock = vi.mocked(resolveOperatorWorkspaceAccessForRequest);
const getGbAgentAccessDecisionMock = vi.mocked(getGbAgentAccessDecision);
const getSettingsOverviewMock = vi.mocked(getSettingsOverview);

const request = () => new Request("http://localhost/api/inbox/gb-agent/access");

const configuredOverview = {
	developer: {
		integrations: [
			{
				id: "gb-customer-agent",
				enabled: true,
				status: "configured",
				endpointUrl: "https://gb-agent.example.com/api/agent/draft-run",
			},
		],
	},
};

describe("GET /api/inbox/gb-agent/access", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		getGbAgentAccessDecisionMock.mockReset();
		getSettingsOverviewMock.mockReset();
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		} as never);
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		} as never);
		getSettingsOverviewMock.mockResolvedValue(configuredOverview as never);
		getGbAgentAccessDecisionMock.mockImplementation(
			async ({ mode }) =>
				({
					workspaceId: "ws-1",
					userId: "user-1",
					mode: mode as
						| "draft_reply"
						| "draft_with_me"
						| "human_review_preview",
					allowed: mode === "draft_reply",
					reason: mode === "draft_reply" ? null : "mode_disabled",
					settings: {},
				}) as never,
		);
	});

	it("returns 401/403 without leaking access state", async () => {
		authMock.mockResolvedValueOnce({ userId: null, user: null } as never);
		const unauthenticated = await GET(request());
		expect(unauthenticated.status).toBe(401);
		expect(getSettingsOverviewMock).not.toHaveBeenCalled();

		authMock.mockResolvedValueOnce({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		} as never);
		resolveAccessMock.mockResolvedValueOnce({
			status: "no_workspace",
			nextStep: "create_workspace",
		} as never);
		const forbidden = await GET(request());
		expect(forbidden.status).toBe(403);
	});

	it("returns connector-configured access decisions for each GB-Agent mode", async () => {
		const response = await GET(request());
		expect(response.status).toBe(200);
		expect(getGbAgentAccessDecisionMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "user-1",
			mode: "draft_reply",
		});
		expect(getGbAgentAccessDecisionMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "user-1",
			mode: "draft_with_me",
		});
		expect(getGbAgentAccessDecisionMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			userId: "user-1",
			mode: "human_review_preview",
		});
		await expect(response.json()).resolves.toEqual({
			connectorConfigured: true,
			modes: {
				draft_reply: { allowed: true, reason: null },
				draft_with_me: { allowed: false, reason: "mode_disabled" },
				human_review_preview: { allowed: false, reason: "mode_disabled" },
			},
		});
	});

	it("denies all modes when the connector endpoint is not configured", async () => {
		getSettingsOverviewMock.mockResolvedValueOnce({
			developer: { integrations: [] },
		} as never);
		const response = await GET(request());
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({
			connectorConfigured: false,
			modes: {
				draft_reply: { allowed: false, reason: "connector_not_configured" },
				draft_with_me: { allowed: false, reason: "connector_not_configured" },
				human_review_preview: {
					allowed: false,
					reason: "connector_not_configured",
				},
			},
		});
	});
});
