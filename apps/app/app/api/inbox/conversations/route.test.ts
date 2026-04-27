import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const listConversationsMock = vi.hoisted(() => vi.fn());
const startConversationForContactMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

vi.mock("@repo/database", () => ({
	listConversations: listConversationsMock,
	startConversationForContact: startConversationForContactMock,
}));

const activeAccess = {
	status: "active",
	workspace: { id: "ws-1" },
};

const conversation = {
	id: "conv-1",
	contact: { id: "contact-1", name: "Ava Chen", phoneNumber: "+15551234567" },
	messages: [],
};

describe("/api/inbox/conversations", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		listConversationsMock.mockReset();
		startConversationForContactMock.mockReset();
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue(activeAccess);
	});

	it("starts an inbox conversation for a selected contact", async () => {
		startConversationForContactMock.mockResolvedValue({
			mode: "created",
			conversation,
		});
		const { POST } = await import("./route");

		const response = await POST(
			new Request("http://localhost/api/inbox/conversations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ contactId: "contact-1" }),
			}),
		);

		expect(response.status).toBe(201);
		expect(resolveAccessMock).toHaveBeenCalledWith(
			expect.objectContaining({
				request: expect.any(Request),
				userId: "user-1",
			}),
		);
		expect(startConversationForContactMock).toHaveBeenCalledWith(
			"ws-1",
			"contact-1",
		);
		await expect(response.json()).resolves.toEqual({
			mode: "created",
			conversation,
		});
	});

	it("returns 200 when a conversation already exists for the contact", async () => {
		startConversationForContactMock.mockResolvedValue({
			mode: "existing",
			conversation,
		});
		const { POST } = await import("./route");

		const response = await POST(
			new Request("http://localhost/api/inbox/conversations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ contactId: "contact-1" }),
			}),
		);

		expect(response.status).toBe(200);
		await expect(response.json()).resolves.toMatchObject({ mode: "existing" });
	});

	it("rejects missing contact ids", async () => {
		const { POST } = await import("./route");

		const response = await POST(
			new Request("http://localhost/api/inbox/conversations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({}),
			}),
		);

		expect(response.status).toBe(400);
		expect(startConversationForContactMock).not.toHaveBeenCalled();
	});

	it("does not allow starting conversations without workspace access", async () => {
		resolveAccessMock.mockResolvedValue({ status: "pending_access" });
		const { POST } = await import("./route");

		const response = await POST(
			new Request("http://localhost/api/inbox/conversations", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ contactId: "contact-1" }),
			}),
		);

		expect(response.status).toBe(403);
		expect(startConversationForContactMock).not.toHaveBeenCalled();
	});
});
