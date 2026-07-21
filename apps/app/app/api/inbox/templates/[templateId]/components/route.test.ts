import { auth } from "@repo/auth/server";
import { getTemplateComponents } from "@repo/database";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";
import { GET } from "./route";

vi.mock("@repo/auth/server", () => ({ auth: vi.fn() }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: vi.fn(),
}));
vi.mock("@repo/database", () => ({
	getTemplateComponents: vi.fn(),
}));
vi.mock("@repo/observability/error", () => ({
	captureException: vi.fn(),
}));

const authMock = vi.mocked(auth);
const resolveAccessMock = vi.mocked(resolveOperatorWorkspaceAccessForRequest);
const getTemplateComponentsMock = vi.mocked(getTemplateComponents);

const request = () =>
	new Request("http://localhost/api/inbox/templates/tpl-1/components");
const context = (templateId = "tpl-1") => ({
	params: Promise.resolve({ templateId }),
});

const components = [
	{ type: "BODY", text: "Ciao {{1}}" },
	{ type: "HEADER", text: "Benvenuto" },
];

describe("GET /api/inbox/templates/[templateId]/components", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		getTemplateComponentsMock.mockReset();
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		} as never);
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		} as never);
		getTemplateComponentsMock.mockResolvedValue(components);
	});

	it("returns 401 when unauthenticated", async () => {
		authMock.mockResolvedValueOnce({ userId: null, user: null } as never);
		const res = await GET(request(), context());
		expect(res.status).toBe(401);
		expect(getTemplateComponentsMock).not.toHaveBeenCalled();
	});

	it("returns 403 when the operator has no active workspace", async () => {
		resolveAccessMock.mockResolvedValueOnce({
			status: "no_workspace",
			nextStep: "create_workspace",
		} as never);
		const res = await GET(request(), context());
		expect(res.status).toBe(403);
		expect(getTemplateComponentsMock).not.toHaveBeenCalled();
	});

	it("returns 400 for an empty / over-long template id", async () => {
		const res = await GET(request(), context("   "));
		expect(res.status).toBe(400);
		expect(getTemplateComponentsMock).not.toHaveBeenCalled();
	});

	it("returns the template components scoped to the operator workspace", async () => {
		const res = await GET(request(), context());
		expect(res.status).toBe(200);
		expect(getTemplateComponentsMock).toHaveBeenCalledWith("tpl-1", "ws-1");
		await expect(res.json()).resolves.toEqual({ components });
	});
});
