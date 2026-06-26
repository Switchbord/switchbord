import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const searchMessagesMock = vi.hoisted(() => vi.fn());
const searchConversationsMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	searchMessages: searchMessagesMock,
	searchConversations: searchConversationsMock,
}));

const activeAccess = {
	status: "active",
	workspace: { id: "ws-1" },
};

describe("/api/search", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		createAdminClientMock.mockReset();
		searchMessagesMock.mockReset();
		searchConversationsMock.mockReset();

		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue(activeAccess);
		createAdminClientMock.mockReturnValue({});
	});

	it("returns 401 when unauthenticated", async () => {
		authMock.mockResolvedValue({ userId: null });
		const { GET } = await import("./route");
		const response = await GET(
			new Request("http://localhost/api/search?q=hello"),
		);
		expect(response.status).toBe(401);
	});

	it("returns 403 when access is not active", async () => {
		resolveAccessMock.mockResolvedValue({ status: "pending_access" });
		const { GET } = await import("./route");
		const response = await GET(
			new Request("http://localhost/api/search?q=hello"),
		);
		expect(response.status).toBe(403);
	});

	it("returns empty when query is blank", async () => {
		const { GET } = await import("./route");
		const response = await GET(
			new Request("http://localhost/api/search?q=%20"),
		);
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toEqual({ results: [], total: 0 });
		expect(searchMessagesMock).not.toHaveBeenCalled();
		expect(searchConversationsMock).not.toHaveBeenCalled();
	});

	it("delegates to unified conversation search by default", async () => {
		searchConversationsMock.mockResolvedValue({
			results: [
				{
					conversationId: "conv-1",
					contactName: "Alice",
					lastMessageAt: "2026-05-01T00:00:00Z",
					matchCount: 2,
					topMatch: "hello world",
					matchedFields: ["name", "message"],
					score: 120,
				},
			],
			total: 1,
		});
		const { GET } = await import("./route");
		const response = await GET(
			new Request("http://localhost/api/search?q=hello"),
		);
		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({
			results: [{ conversationId: "conv-1" }],
			total: 1,
		});
		expect(searchConversationsMock).toHaveBeenCalledWith(
			expect.anything(),
			"ws-1",
			"hello",
			expect.objectContaining({ limit: 20, offset: 0 }),
		);
		expect(searchMessagesMock).not.toHaveBeenCalled();
	});

	it("delegates to searchConversations and surfaces unioned contact+message hits", async () => {
		searchConversationsMock.mockResolvedValue({
			results: [
				{
					conversationId: "conv-1",
					contactName: "Alice",
					lastMessageAt: "2026-05-01T00:00:00Z",
					matchCount: 2,
					topMatch: "alice came by",
				},
				{
					conversationId: "conv-2",
					contactName: "Bob",
					lastMessageAt: "2026-04-30T00:00:00Z",
					matchCount: 1,
					topMatch: "+15559999999",
				},
			],
			total: 2,
		});
		const { GET } = await import("./route");
		const response = await GET(
			new Request(
				"http://localhost/api/search?q=alice&type=conversations&limit=50",
			),
		);
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.total).toBe(2);
		expect(body.results).toHaveLength(2);
		expect(body.results[0]).toMatchObject({
			conversationId: "conv-1",
			matchCount: 2,
		});
		expect(searchConversationsMock).toHaveBeenCalledWith(
			expect.anything(),
			"ws-1",
			"alice",
			expect.objectContaining({ limit: 50, offset: 0 }),
		);
	});

	it("returns 500 when adapter throws", async () => {
		searchConversationsMock.mockRejectedValue(new Error("boom"));
		const { GET } = await import("./route");
		const response = await GET(
			new Request("http://localhost/api/search?q=hello"),
		);
		expect(response.status).toBe(500);
	});
});
