import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const assignConversationToOperatorMock = vi.hoisted(() => vi.fn());
const broadcastEventMock = vi.hoisted(() => vi.fn());
const unassignConversationFromOperatorMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({
	auth: authMock,
}));

vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

vi.mock("@repo/database", () => ({
	assignConversationToOperator: assignConversationToOperatorMock,
	broadcastEvent: broadcastEventMock,
	CONVERSATION_UPDATED: "conversation.updated",
	unassignConversationFromOperator: unassignConversationFromOperatorMock,
}));

const routeContext = {
	params: Promise.resolve({ conversationId: "conv-1" }),
};

const makeRequest = (body: unknown) =>
	new Request("http://localhost/api/conversations/conv-1/assign", {
		method: "PATCH",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});

describe("PATCH /api/conversations/[conversationId]/assign", () => {
	beforeEach(() => {
		authMock.mockReset();
		resolveAccessMock.mockReset();
		assignConversationToOperatorMock.mockReset();
		broadcastEventMock.mockReset();
		unassignConversationFromOperatorMock.mockReset();

		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "operator@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: "ws-1" },
		});
	});

	it("rejects ambiguous empty assignment requests instead of unassigning", async () => {
		const { PATCH } = await import("./route");

		const response = await PATCH(makeRequest({}), routeContext);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "explicit_assignment_intent_required",
		});
		expect(assignConversationToOperatorMock).not.toHaveBeenCalled();
		expect(unassignConversationFromOperatorMock).not.toHaveBeenCalled();
		expect(broadcastEventMock).not.toHaveBeenCalled();
	});

	it("rejects empty request bodies as invalid instead of unassigning", async () => {
		const { PATCH } = await import("./route");

		const response = await PATCH(
			new Request("http://localhost/api/conversations/conv-1/assign", {
				method: "PATCH",
			}),
			routeContext,
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_payload" });
		expect(assignConversationToOperatorMock).not.toHaveBeenCalled();
		expect(unassignConversationFromOperatorMock).not.toHaveBeenCalled();
		expect(broadcastEventMock).not.toHaveBeenCalled();
	});

	it("unassigns only when the caller sends the explicit unassign intent", async () => {
		const { PATCH } = await import("./route");

		const response = await PATCH(
			makeRequest({ intent: "unassign" }),
			routeContext,
		);

		expect(response.status).toBe(200);
		expect(unassignConversationFromOperatorMock).toHaveBeenCalledWith(
			"ws-1",
			"conv-1",
		);
		expect(assignConversationToOperatorMock).not.toHaveBeenCalled();
		expect(broadcastEventMock).toHaveBeenCalledWith(
			"ws-1",
			"conversation.updated",
			expect.objectContaining({
				conversationId: "conv-1",
				action: "unassigned",
			}),
		);
	});

	it("assigns when an operator id is present", async () => {
		const { PATCH } = await import("./route");
		const operatorId = "11111111-1111-4111-8111-111111111111";

		const response = await PATCH(
			makeRequest({ intent: "assign", operatorId }),
			routeContext,
		);

		expect(response.status).toBe(200);
		expect(assignConversationToOperatorMock).toHaveBeenCalledWith(
			"ws-1",
			"conv-1",
			operatorId,
		);
		expect(unassignConversationFromOperatorMock).not.toHaveBeenCalled();
		expect(broadcastEventMock).toHaveBeenCalledWith(
			"ws-1",
			"conversation.updated",
			expect.objectContaining({
				conversationId: "conv-1",
				action: "assigned",
			}),
		);
	});
});
