import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const listWhatsappFlowsMock = vi.hoisted(() => vi.fn());
const upsertWhatsappFlowMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireSettingsAccess: requireSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	listWhatsappFlows: listWhatsappFlowsMock,
	upsertWhatsappFlow: upsertWhatsappFlowMock,
}));

describe("/api/whatsapp-flows", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		listWhatsappFlowsMock.mockReset();
		upsertWhatsappFlowMock.mockReset();
	});

	it("returns 401 when unauthenticated", async () => {
		requireSettingsAccessMock.mockRejectedValue(new Error("unauthenticated"));
		const { GET } = await import("./route");

		const response = await GET();

		expect(response.status).toBe(401);
		expect(listWhatsappFlowsMock).not.toHaveBeenCalled();
	});

	it("lists flows for the authenticated workspace", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
			userId: "user-1",
		});
		listWhatsappFlowsMock.mockResolvedValue([{ id: "flow-1", name: "Futura" }]);
		const { GET } = await import("./route");

		const response = await GET();
		const body = await response.json();

		expect(response.status).toBe(200);
		expect(listWhatsappFlowsMock).toHaveBeenCalledWith("workspace-1");
		expect(body.flows).toEqual([{ id: "flow-1", name: "Futura" }]);
	});

	it("rejects invalid create JSON without calling the database", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
			userId: "user-1",
		});
		const { POST } = await import("./route");
		const request = new Request("http://test.local/api/whatsapp-flows", {
			method: "POST",
			body: "{not-json",
		});

		const response = await POST(request);

		expect(response.status).toBe(400);
		expect(upsertWhatsappFlowMock).not.toHaveBeenCalled();
	});

	it("creates a draft flow scoped to the authenticated workspace", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
			userId: "user-1",
		});
		upsertWhatsappFlowMock.mockResolvedValue({ id: "flow-1", name: "Futura" });
		const { POST } = await import("./route");
		const request = new Request("http://test.local/api/whatsapp-flows", {
			method: "POST",
			body: JSON.stringify({
				workspaceId: "malicious-workspace",
				name: "Futura Quote Interest",
				slug: "futura_quote_interest",
				flowJson: { version: "5.0", screens: [] },
			}),
		});

		const response = await POST(request);
		const body = await response.json();

		expect(response.status).toBe(201);
		expect(upsertWhatsappFlowMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "workspace-1",
				createdBy: "user-1",
				flowJsonVersion: "7.3",
				localStatus: "draft",
				name: "Futura Quote Interest",
				slug: "futura_quote_interest",
			}),
		);
		expect(body.flow).toEqual({ id: "flow-1", name: "Futura" });
	});
});
