import { beforeEach, describe, expect, it, vi } from "vitest";

const requireDeveloperConfigAccessMock = vi.hoisted(() => vi.fn());
const createInboundWebhookConfigMock = vi.hoisted(() => vi.fn());
const listInboundWebhookConfigsMock = vi.hoisted(() => vi.fn());
const listInboundWebhookRunsMock = vi.hoisted(() => vi.fn());
const listTemplatesMock = vi.hoisted(() => vi.fn());
const listWorkflowDefinitionsMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireDeveloperConfigAccess: requireDeveloperConfigAccessMock,
}));

vi.mock("@repo/database", () => ({
	createInboundWebhookConfig: createInboundWebhookConfigMock,
	listInboundWebhookConfigs: listInboundWebhookConfigsMock,
	listInboundWebhookRuns: listInboundWebhookRunsMock,
	listTemplates: listTemplatesMock,
	listWorkflowDefinitions: listWorkflowDefinitionsMock,
}));

const { GET, POST } = await import("./route");

const approvedUtilityTemplate = {
	id: "template-1",
	name: "option_expiry",
	locale: "it",
	status: "approved",
	category: "utility",
	workspaceHidden: false,
};

const webhookWorkflow = {
	id: "workflow-1",
	name: "Option expiry workflow",
	triggerType: "webhook",
	status: "draft",
};

const callMissedWorkflow = {
	id: "workflow-call-missed",
	name: "Missed call recovery",
	triggerType: "call_missed",
	status: "draft",
};

const makePostRequest = (body: Record<string, unknown>) =>
	new Request("http://localhost/api/settings/inbound-webhooks", {
		method: "POST",
		body: JSON.stringify(body),
	});

describe("/api/settings/inbound-webhooks", () => {
	beforeEach(() => {
		requireDeveloperConfigAccessMock.mockReset();
		createInboundWebhookConfigMock.mockReset();
		listInboundWebhookConfigsMock.mockReset();
		listInboundWebhookRunsMock.mockReset();
		listTemplatesMock.mockReset();
		listWorkflowDefinitionsMock.mockReset();
		requireDeveloperConfigAccessMock.mockResolvedValue({
			userId: "user-1",
			workspaceId: "ws-1",
		});
		listInboundWebhookConfigsMock.mockResolvedValue([{ id: "cfg-1" }]);
		listInboundWebhookRunsMock.mockResolvedValue([{ id: "run-1" }]);
		listTemplatesMock.mockResolvedValue([approvedUtilityTemplate]);
		listWorkflowDefinitionsMock.mockResolvedValue([webhookWorkflow]);
	});

	it("includes webhook-trigger workflows in the settings payload", async () => {
		const response = await GET();

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			configs: [{ id: "cfg-1" }],
			runs: [{ id: "run-1" }],
			templates: [approvedUtilityTemplate],
			workflows: [webhookWorkflow],
		});
		expect(listWorkflowDefinitionsMock).toHaveBeenCalledWith({
			workspaceId: "ws-1",
			limit: 100,
		});
	});

	it("creates a dry-run webhook linked to a workspace workflow", async () => {
		createInboundWebhookConfigMock.mockResolvedValue({
			config: { id: "cfg-1", workflowId: "workflow-1" },
			secret: "whsec_test",
		});

		const response = await POST(
			makePostRequest({
				name: "Option expiry inbound",
				templateName: "option_expiry",
				templateLocale: "it",
				mapping: { to: "customer.phone" },
				workflowId: "workflow-1",
			}),
		);

		expect(response.status).toBe(200);
		expect(createInboundWebhookConfigMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "ws-1",
				createdBy: "user-1",
				name: "Option expiry inbound",
				templateName: "option_expiry",
				templateLocale: "it",
				allowedTemplateNames: ["option_expiry"],
				dryRun: true,
				isEnabled: false,
				workflowId: "workflow-1",
			}),
		);
	});

	it("rejects workflow ids outside the workspace webhook registry", async () => {
		listWorkflowDefinitionsMock.mockResolvedValue([]);

		const response = await POST(
			makePostRequest({
				name: "Option expiry inbound",
				templateName: "option_expiry",
				workflowId: "workflow-other",
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "workflow_not_found" });
		expect(createInboundWebhookConfigMock).not.toHaveBeenCalled();
	});

	it("creates missed-call recovery webhook configs using call_missed workflows", async () => {
		listWorkflowDefinitionsMock.mockResolvedValue([callMissedWorkflow]);
		createInboundWebhookConfigMock.mockResolvedValue({
			config: { id: "cfg-call-missed", workflowId: "workflow-call-missed" },
			secret: "whsec_test",
		});

		const response = await POST(
			makePostRequest({
				name: "Missed call recovery inbound",
				templateName: "option_expiry",
				templateLocale: "it",
				actionType: "missed_call_recovery",
				workflowId: "workflow-call-missed",
			}),
		);

		expect(response.status).toBe(200);
		expect(createInboundWebhookConfigMock).toHaveBeenCalledWith(
			expect.objectContaining({
				actionType: "missed_call_recovery",
				workflowId: "workflow-call-missed",
			}),
		);
	});

	it("rejects missed-call recovery webhook configs bound to non-call_missed workflows", async () => {
		listWorkflowDefinitionsMock.mockResolvedValue([webhookWorkflow]);

		const response = await POST(
			makePostRequest({
				name: "Missed call recovery inbound",
				templateName: "option_expiry",
				actionType: "missed_call_recovery",
				workflowId: "workflow-1",
			}),
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "workflow_not_found" });
		expect(createInboundWebhookConfigMock).not.toHaveBeenCalled();
	});
});
