import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const validateWhatsappFlowMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireSettingsAccess: requireSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	validateWhatsappFlow: validateWhatsappFlowMock,
}));

const params = { params: Promise.resolve({ flowId: "flow-1" }) };

describe("POST /api/whatsapp-flows/[flowId]/validate", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		validateWhatsappFlowMock.mockReset();
	});

	it("returns 401 when unauthenticated", async () => {
		requireSettingsAccessMock.mockRejectedValue(new Error("unauthenticated"));
		const { POST } = await import("./route");

		const response = await POST(new Request("http://test.local"), params);

		expect(response.status).toBe(401);
		expect(validateWhatsappFlowMock).not.toHaveBeenCalled();
	});

	it("validates a flow scoped to the authenticated workspace", async () => {
		requireSettingsAccessMock.mockResolvedValue({ workspaceId: "workspace-1" });
		validateWhatsappFlowMock.mockResolvedValue({
			ok: true,
			issues: [],
			flow: { id: "flow-1" },
		});
		const { POST } = await import("./route");

		const response = await POST(new Request("http://test.local"), params);
		const body = await response.json();

		expect(response.status).toBe(200);
		expect(validateWhatsappFlowMock).toHaveBeenCalledWith(
			"workspace-1",
			"flow-1",
		);
		expect(body.result.ok).toBe(true);
	});

	it("returns 404 for missing flow", async () => {
		requireSettingsAccessMock.mockResolvedValue({ workspaceId: "workspace-1" });
		validateWhatsappFlowMock.mockRejectedValue(new Error("flow_not_found"));
		const { POST } = await import("./route");

		const response = await POST(new Request("http://test.local"), params);

		expect(response.status).toBe(404);
	});
});
