import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const getConversationByIdMock = vi.hoisted(() => vi.fn());
const markConversationReadMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

vi.mock("@repo/database", () => ({
	getConversationById: getConversationByIdMock,
	markConversationRead: markConversationReadMock,
}));

const activeAccess = {
	status: "active",
	workspace: { id: "ws-1" },
};

const conversation = {
	id: "conv-1",
	contact: { id: "contact-1", name: "Ava Chen", phoneNumber: "+155****4567" },
	status: "open",
	unreadCount: 5,
	messages: [],
};

const getRouteContext = (conversationId = "conv-1") => ({
	params: Promise.resolve({ conversationId }),
});

describe("/api/inbox/conversations/[conversationId]", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		getConversationByIdMock.mockReset();
		markConversationReadMock.mockReset();
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue(activeAccess);
	});

	it("marks unread inbox conversations read when an operator opens them", async () => {
		getConversationByIdMock.mockResolvedValue(conversation);
		markConversationReadMock.mockResolvedValue({
			...conversation,
			unreadCount: 0,
		});
		const { GET } = await import("./route");

		const response = await GET(
			new Request("http://localhost/api/inbox/conversations/conv-1"),
			getRouteContext(),
		);

		expect(response.status).toBe(200);
		expect(markConversationReadMock).toHaveBeenCalledWith("conv-1", "ws-1");
		await expect(response.json()).resolves.toMatchObject({
			conversation: { id: "conv-1", unreadCount: 0 },
		});
	});

	it("does not issue a read update for already-read conversations", async () => {
		getConversationByIdMock.mockResolvedValue({
			...conversation,
			unreadCount: 0,
		});
		const { GET } = await import("./route");

		const response = await GET(
			new Request("http://localhost/api/inbox/conversations/conv-1"),
			getRouteContext(),
		);

		expect(response.status).toBe(200);
		expect(markConversationReadMock).not.toHaveBeenCalled();
	});

	it("returns not found if the read update cannot find the conversation", async () => {
		getConversationByIdMock.mockResolvedValue(conversation);
		markConversationReadMock.mockResolvedValue(null);
		const { GET } = await import("./route");

		const response = await GET(
			new Request("http://localhost/api/inbox/conversations/conv-1"),
			getRouteContext(),
		);

		expect(response.status).toBe(404);
	});

	it("does not mark missing conversations read", async () => {
		getConversationByIdMock.mockResolvedValue(null);
		const { GET } = await import("./route");

		const response = await GET(
			new Request("http://localhost/api/inbox/conversations/missing"),
			getRouteContext("missing"),
		);

		expect(response.status).toBe(404);
		expect(markConversationReadMock).not.toHaveBeenCalled();
	});
});
