import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const getWhatsappFlowByIdMock = vi.hoisted(() => vi.fn());
const upsertWhatsappFlowMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireSettingsAccess: requireSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	getWhatsappFlowById: getWhatsappFlowByIdMock,
	upsertWhatsappFlow: upsertWhatsappFlowMock,
}));

const params = { params: Promise.resolve({ flowId: "flow-1" }) };

describe("/api/whatsapp-flows/[flowId]", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		getWhatsappFlowByIdMock.mockReset();
		upsertWhatsappFlowMock.mockReset();
	});

	it("returns 401 when unauthenticated", async () => {
		requireSettingsAccessMock.mockRejectedValue(new Error("unauthenticated"));
		const { GET } = await import("./route");

		const response = await GET(new Request("http://test.local"), params);

		expect(response.status).toBe(401);
		expect(getWhatsappFlowByIdMock).not.toHaveBeenCalled();
	});

	it("loads detail scoped to authenticated workspace", async () => {
		requireSettingsAccessMock.mockResolvedValue({ workspaceId: "workspace-1" });
		getWhatsappFlowByIdMock.mockResolvedValue({ id: "flow-1", name: "Futura" });
		const { GET } = await import("./route");

		const response = await GET(new Request("http://test.local"), params);
		const body = await response.json();

		expect(response.status).toBe(200);
		expect(getWhatsappFlowByIdMock).toHaveBeenCalledWith(
			"workspace-1",
			"flow-1",
		);
		expect(body.flow).toEqual({ id: "flow-1", name: "Futura" });
	});

	it("returns 404 for missing flow", async () => {
		requireSettingsAccessMock.mockResolvedValue({ workspaceId: "workspace-1" });
		getWhatsappFlowByIdMock.mockResolvedValue(null);
		const { GET } = await import("./route");

		const response = await GET(new Request("http://test.local"), params);

		expect(response.status).toBe(404);
	});

	it("rejects invalid patch JSON", async () => {
		requireSettingsAccessMock.mockResolvedValue({ workspaceId: "workspace-1" });
		const { PATCH } = await import("./route");
		const request = new Request("http://test.local", {
			method: "PATCH",
			body: "{bad-json",
		});

		const response = await PATCH(request, params);

		expect(response.status).toBe(400);
		expect(upsertWhatsappFlowMock).not.toHaveBeenCalled();
	});

	it("updates a draft flow using the authenticated workspace", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "workspace-1",
			userId: "user-1",
		});
		getWhatsappFlowByIdMock.mockResolvedValue({
			id: "flow-1",
			name: "Old name",
			slug: "old_slug",
			categories: ["OTHER"],
			flowJson: { version: "5.0", screens: [] },
			flowJsonVersion: "5.0",
			dataApiVersion: null,
			channelId: null,
			metaFlowId: null,
			metaStatus: "draft",
			localStatus: "draft",
			previewUrl: null,
			endpointUri: null,
		});
		upsertWhatsappFlowMock.mockResolvedValue({
			id: "flow-1",
			name: "New name",
		});
		const { PATCH } = await import("./route");
		const request = new Request("http://test.local", {
			method: "PATCH",
			body: JSON.stringify({
				workspaceId: "malicious-workspace",
				name: "New name",
			}),
		});

		const response = await PATCH(request, params);
		const body = await response.json();

		expect(response.status).toBe(200);
		expect(upsertWhatsappFlowMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspaceId: "workspace-1",
				flowId: "flow-1",
				name: "New name",
				slug: "old_slug",
				localStatus: "draft",
			}),
		);
		expect(body.flow).toEqual({ id: "flow-1", name: "New name" });
	});
});
