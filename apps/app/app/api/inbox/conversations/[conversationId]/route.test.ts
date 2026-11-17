import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const getConversationByIdMarkingReadMock = vi.hoisted(() => vi.fn());
const getConversationByIdMock = vi.hoisted(() => vi.fn());
const markConversationReadMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

vi.mock("@repo/database", () => ({
	getConversationByIdMarkingRead: getConversationByIdMarkingReadMock,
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
	unreadCount: 0,
	messages: [],
};

const getRouteContext = (conversationId = "conv-1") => ({
	params: Promise.resolve({ conversationId }),
});

describe("/api/inbox/conversations/[conversationId]", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		getConversationByIdMarkingReadMock.mockReset();
		getConversationByIdMock.mockReset();
		markConversationReadMock.mockReset();
		vi.unstubAllEnvs();
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue(activeAccess);
	});

	it("loads the conversation once, marking it read (BORD-1097 API-04)", async () => {
		getConversationByIdMarkingReadMock.mockResolvedValue(conversation);
		const { GET } = await import("./route");

		const response = await GET(
			new Request("http://localhost/api/inbox/conversations/conv-1"),
			getRouteContext(),
		);

		expect(response.status).toBe(200);
		expect(getConversationByIdMarkingReadMock).toHaveBeenCalledTimes(1);
		expect(getConversationByIdMarkingReadMock).toHaveBeenCalledWith(
			"conv-1",
			"ws-1",
		);
		// No second hydration through the old read-then-mark pair.
		expect(getConversationByIdMock).not.toHaveBeenCalled();
		expect(markConversationReadMock).not.toHaveBeenCalled();
		await expect(response.json()).resolves.toMatchObject({
			conversation: { id: "conv-1", unreadCount: 0 },
		});
	});

	it("reports the request shape in Server-Timing", async () => {
		getConversationByIdMarkingReadMock.mockResolvedValue(conversation);
		const { GET } = await import("./route");

		const response = await GET(
			new Request("http://localhost/api/inbox/conversations/conv-1"),
			getRouteContext(),
		);

		const serverTiming = response.headers.get("Server-Timing") ?? "";
		expect(serverTiming).toMatch(/^total;dur=[\d.]+/);
		expect(serverTiming).toContain("sb-calls;dur=");
		expect(serverTiming).toContain("sb-waves;dur=");
	});

	it("omits Server-Timing when INBOX_SERVER_TIMING=0", async () => {
		vi.stubEnv("INBOX_SERVER_TIMING", "0");
		getConversationByIdMarkingReadMock.mockResolvedValue(conversation);
		const { GET } = await import("./route");

		const response = await GET(
			new Request("http://localhost/api/inbox/conversations/conv-1"),
			getRouteContext(),
		);

		expect(response.status).toBe(200);
		expect(response.headers.get("Server-Timing")).toBeNull();
	});

	it("returns not found for missing conversations", async () => {
		getConversationByIdMarkingReadMock.mockResolvedValue(null);
		const { GET } = await import("./route");

		const response = await GET(
			new Request("http://localhost/api/inbox/conversations/missing"),
			getRouteContext("missing"),
		);

		expect(response.status).toBe(404);
	});

	it("returns 401 when unauthenticated", async () => {
		authMock.mockResolvedValue({ userId: null, user: null });
		const { GET } = await import("./route");

		const response = await GET(
			new Request("http://localhost/api/inbox/conversations/conv-1"),
			getRouteContext(),
		);

		expect(response.status).toBe(401);
		expect(getConversationByIdMarkingReadMock).not.toHaveBeenCalled();
	});
});
