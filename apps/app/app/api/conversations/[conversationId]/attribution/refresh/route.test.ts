import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const findCtwaAttributionMock = vi.hoisted(() => vi.fn());
const enrichCtwaAttributionMock = vi.hoisted(() => vi.fn());
const queueCtwaAttributionMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn(() => ({}) as never));

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	findCtwaAttributionForConversation: findCtwaAttributionMock,
	enrichCtwaAttributionInSupabase: enrichCtwaAttributionMock,
	queueCtwaAttributionEnrichmentJob: queueCtwaAttributionMock,
}));

const routeContext = (conversationId = "conv-1") => ({
	params: Promise.resolve({ conversationId }),
});

const makeRequest = () =>
	new Request("http://localhost/api/conversations/conv-1/attribution/refresh", {
		method: "POST",
	});

describe("POST /api/conversations/[conversationId]/attribution/refresh", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		findCtwaAttributionMock.mockReset();
		enrichCtwaAttributionMock.mockReset();
		queueCtwaAttributionMock.mockReset();
		createAdminClientMock.mockReset();
		createAdminClientMock.mockReturnValue({} as never);

		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		});
	});

	it("returns 401 when the caller is unauthenticated", async () => {
		authMock.mockResolvedValue({ userId: null, user: null });
		const { POST } = await import("./route");

		const response = await POST(makeRequest(), routeContext());

		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({ error: "unauthenticated" });
		expect(findCtwaAttributionMock).not.toHaveBeenCalled();
	});

	it("returns 403 when the operator workspace access is not active", async () => {
		resolveAccessMock.mockResolvedValue({ status: "blocked", workspace: null });
		const { POST } = await import("./route");

		const response = await POST(makeRequest(), routeContext());

		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: "forbidden" });
		expect(findCtwaAttributionMock).not.toHaveBeenCalled();
	});

	it("returns 404 when no CTWA attribution exists for that conversation in this workspace", async () => {
		findCtwaAttributionMock.mockResolvedValue(null);
		const { POST } = await import("./route");

		const response = await POST(makeRequest(), routeContext());

		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({
			error: "no_ctwa_attribution",
		});
		expect(findCtwaAttributionMock).toHaveBeenCalledWith(expect.anything(), {
			workspaceId: "ws-1",
			conversationId: "conv-1",
		});
		expect(enrichCtwaAttributionMock).not.toHaveBeenCalled();
	});

	it("scopes the attribution lookup by the session workspaceId, not by request input", async () => {
		findCtwaAttributionMock.mockResolvedValue({
			id: "attrib-1",
			sourceId: "src-1",
		});
		enrichCtwaAttributionMock.mockResolvedValue({
			attributionId: "attrib-1",
			enrichmentStatus: "enriched",
			summary: "ok",
		});
		const { POST } = await import("./route");

		await POST(makeRequest(), routeContext());

		// The session workspace, not anything from the request, drives both calls.
		expect(findCtwaAttributionMock).toHaveBeenCalledWith(expect.anything(), {
			workspaceId: "ws-1",
			conversationId: "conv-1",
		});
		expect(enrichCtwaAttributionMock).toHaveBeenCalledWith(expect.anything(), {
			attributionId: "attrib-1",
			workspaceId: "ws-1",
		});
	});

	it("returns 200 with the enrichment summary on success", async () => {
		findCtwaAttributionMock.mockResolvedValue({
			id: "attrib-1",
			sourceId: "src-1",
		});
		enrichCtwaAttributionMock.mockResolvedValue({
			attributionId: "attrib-1",
			enrichmentStatus: "enriched",
			summary: "enriched ad=ad-1 …",
		});
		const { POST } = await import("./route");

		const response = await POST(makeRequest(), routeContext());

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			attributionId: "attrib-1",
			enrichmentStatus: "enriched",
		});
	});

	it("falls back to queuing a worker job when inline enrichment throws", async () => {
		findCtwaAttributionMock.mockResolvedValue({
			id: "attrib-1",
			sourceId: "src-1",
		});
		enrichCtwaAttributionMock.mockRejectedValue(new Error("graph timeout"));
		const { POST } = await import("./route");

		const response = await POST(makeRequest(), routeContext());

		expect(response.status).toBe(202);
		expect(await response.json()).toMatchObject({
			attributionId: "attrib-1",
			enrichmentStatus: "pending",
		});
		expect(queueCtwaAttributionMock).toHaveBeenCalledWith(expect.anything(), {
			workspaceId: "ws-1",
			attributionId: "attrib-1",
			conversationId: "conv-1",
			sourceId: "src-1",
			reason: "operator-refresh",
		});
	});
});
