import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const listWorkflowDefinitionsMock = vi.hoisted(() => vi.fn());
const createDraftWorkflowDefinitionMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireSettingsAccess: requireSettingsAccessMock,
	requireWorkspaceSettingsAccess: requireSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	listWorkflowDefinitions: listWorkflowDefinitionsMock,
	createDraftWorkflowDefinition: createDraftWorkflowDefinitionMock,
}));

vi.mock("@repo/observability/error", () => ({
	captureException: vi.fn(),
}));

import { GET, POST } from "./route";

describe("/api/workflows", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		listWorkflowDefinitionsMock.mockReset();
		createDraftWorkflowDefinitionMock.mockReset();
		requireSettingsAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
			role: "admin",
		});
	});

	it("lists workflows for the authenticated workspace only", async () => {
		listWorkflowDefinitionsMock.mockResolvedValue([
			{ id: "workflow-1", workspaceId: "ws-1" },
		]);

		const response = await GET(
			new Request("http://localhost/api/workflows?limit=25&offset=5"),
		);
		const body = await response.json();

		expect(response.status).toBe(200);
		expect(listWorkflowDefinitionsMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			limit: 25,
			offset: 5,
		});
		expect(body).toEqual({
			workflows: [{ id: "workflow-1", workspaceId: "ws-1" }],
		});
	});

	it("creates draft workflows using the server-side workspace and user", async () => {
		createDraftWorkflowDefinitionMock.mockResolvedValue({
			id: "workflow-1",
			workspaceId: "ws-1",
			status: "draft",
		});

		const response = await POST(
			new Request("http://localhost/api/workflows", {
				method: "POST",
				body: JSON.stringify({
					workspaceId: "attacker-ws",
					createdBy: "attacker-user",
					name: " Receipt follow-up ",
					description: "Send receipt templates.",
					triggerType: "call_missed",
					triggerConfig: { source: "receipt" },
					definition: {
						actions: [{ type: "send_template", label: "Send receipt" }],
					},
				}),
			}),
		);
		const body = await response.json();

		expect(response.status).toBe(201);
		expect(createDraftWorkflowDefinitionMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			createdBy: "user-1",
			name: "Receipt follow-up",
			description: "Send receipt templates.",
			triggerType: "call_missed",
			triggerConfig: { source: "receipt" },
			definition: {
				actions: [{ type: "send_template", label: "Send receipt" }],
			},
		});
		expect(body.workflow).toEqual({
			id: "workflow-1",
			workspaceId: "ws-1",
			status: "draft",
		});
	});

	it("rejects invalid trigger types before creating a workflow", async () => {
		const response = await POST(
			new Request("http://localhost/api/workflows", {
				method: "POST",
				body: JSON.stringify({ name: "Bad", triggerType: "unsafe" }),
			}),
		);
		const body = await response.json();

		expect(response.status).toBe(400);
		expect(body).toEqual({ error: "trigger_type_invalid" });
		expect(createDraftWorkflowDefinitionMock).not.toHaveBeenCalled();
	});
});
