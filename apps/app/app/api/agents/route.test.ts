import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireSettingsAccess: requireSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
}));

import { POST } from "./route";

const createInsertQuery = () => {
	const state = {
		inserted: null as Record<string, unknown> | null,
	};
	const query = {
		insert: vi.fn((payload: Record<string, unknown>) => {
			state.inserted = payload;
			return query;
		}),
		select: vi.fn(() => query),
		single: vi.fn(async () => ({
			data: { id: "agent-1", ...state.inserted },
			error: null,
		})),
	};
	return { query, state };
};

describe("POST /api/agents", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		createAdminClientMock.mockReset();
	});

	it("persists response agent activation metadata as workspace-scoped agent metadata", async () => {
		requireSettingsAccessMock.mockResolvedValue({ workspaceId: "workspace-1" });
		const { query, state } = createInsertQuery();
		createAdminClientMock.mockReturnValue({
			from: vi.fn(() => query),
		});

		const response = await POST(
			new Request("http://localhost/api/agents", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					name: "GB responder",
					system_prompt: "Draft customer replies only.",
					metadata: {
						responseAgent: {
							runtimeKind: "external_gb_agent",
							endpointUrl:
								"https://gb-customer-agent-production.up.railway.app",
							healthPath: "/api/readyz",
							mode: "campaign_replies",
							campaignResponderEnabled: true,
							afterHoursEnabled: false,
							draftOnly: true,
						},
					},
				}),
			}),
		);

		expect(response.status).toBe(201);
		expect(state.inserted).toMatchObject({
			workspace_id: "workspace-1",
			metadata: {
				responseAgent: {
					runtimeKind: "external_gb_agent",
					endpointUrl: "https://gb-customer-agent-production.up.railway.app",
					mode: "campaign_replies",
					draftOnly: true,
				},
			},
		});
	});
});
