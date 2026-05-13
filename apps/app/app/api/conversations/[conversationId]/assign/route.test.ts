import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const assignConversationToOperatorMock = vi.hoisted(() => vi.fn());
const broadcastEventMock = vi.hoisted(() => vi.fn());
const removeConversationAssigneeFromOperatorMock = vi.hoisted(() => vi.fn());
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
	removeConversationAssigneeFromOperator:
		removeConversationAssigneeFromOperatorMock,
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
		removeConversationAssigneeFromOperatorMock.mockReset();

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
		expect(removeConversationAssigneeFromOperatorMock).not.toHaveBeenCalled();
		expect(broadcastEventMock).toHaveBeenCalledWith(
			"ws-1",
			"conversation.updated",
			expect.objectContaining({
				conversationId: "conv-1",
				action: "assigned",
			}),
		);
	});

	it("removes a specific assignee when requested", async () => {
		const { PATCH } = await import("./route");
		const operatorId = "11111111-1111-4111-8111-111111111111";

		const response = await PATCH(
			makeRequest({ intent: "remove_assignee", operatorId }),
			routeContext,
		);

		expect(response.status).toBe(200);
		expect(removeConversationAssigneeFromOperatorMock).toHaveBeenCalledWith(
			"ws-1",
			"conv-1",
			operatorId,
		);
		expect(assignConversationToOperatorMock).not.toHaveBeenCalled();
		expect(unassignConversationFromOperatorMock).not.toHaveBeenCalled();
		expect(broadcastEventMock).toHaveBeenCalledWith(
			"ws-1",
			"conversation.updated",
			expect.objectContaining({
				conversationId: "conv-1",
				action: "assignee_removed",
			}),
		);
	});

	it("rejects remove_assignee without operator id", async () => {
		const { PATCH } = await import("./route");
		const response = await PATCH(
			makeRequest({ intent: "remove_assignee" }),
			routeContext,
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_payload" });
		expect(removeConversationAssigneeFromOperatorMock).not.toHaveBeenCalled();
	});

	it("rejects unassign payloads that include operator id", async () => {
		const { PATCH } = await import("./route");
		const operatorId = "11111111-1111-4111-8111-111111111111";
		const response = await PATCH(
			makeRequest({ intent: "unassign", operatorId }),
			routeContext,
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_payload" });
		expect(unassignConversationFromOperatorMock).not.toHaveBeenCalled();
	});

	it("accepts implicit assign when operator id is present without intent", async () => {
		const { PATCH } = await import("./route");
		const operatorId = "11111111-1111-4111-8111-111111111111";
		const response = await PATCH(makeRequest({ operatorId }), routeContext);

		expect(response.status).toBe(200);
		expect(assignConversationToOperatorMock).toHaveBeenCalledWith(
			"ws-1",
			"conv-1",
			operatorId,
		);
	});

	it("rejects invalid operator ids", async () => {
		const { PATCH } = await import("./route");
		const response = await PATCH(
			makeRequest({ intent: "assign", operatorId: "not-a-uuid" }),
			routeContext,
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_payload" });
		expect(assignConversationToOperatorMock).not.toHaveBeenCalled();
	});

	it("rejects remove_assignee ids with non-uuid payload", async () => {
		const { PATCH } = await import("./route");
		const response = await PATCH(
			makeRequest({ intent: "remove_assignee", operatorId: "bad-id" }),
			routeContext,
		);

		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_payload" });
		expect(removeConversationAssigneeFromOperatorMock).not.toHaveBeenCalled();
	});

	it("rejects payloads where schema-valid operator ids include surrounding whitespace", async () => {
		const { PATCH } = await import("./route");
		const operatorId = "11111111-1111-4111-8111-111111111111";
		const response = await PATCH(
			makeRequest({ intent: "assign", operatorId: ` ${operatorId} ` }),
			routeContext,
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_payload" });
		expect(assignConversationToOperatorMock).not.toHaveBeenCalled();
	});

	it("returns 400 invalid_id for blank conversation ids", async () => {
		const { PATCH } = await import("./route");
		const response = await PATCH(makeRequest({ intent: "unassign" }), {
			params: Promise.resolve({ conversationId: "  " }),
		});
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: "invalid_id" });
	});

	it("maps unauthenticated access to 401", async () => {
		resolveAccessMock.mockRejectedValueOnce(new Error("unauthenticated"));
		const { PATCH } = await import("./route");
		const response = await PATCH(
			makeRequest({ intent: "unassign" }),
			routeContext,
		);
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({ error: "unauthenticated" });
	});

	it("maps forbidden access to 403", async () => {
		resolveAccessMock.mockRejectedValueOnce(new Error("forbidden"));
		const { PATCH } = await import("./route");
		const response = await PATCH(
			makeRequest({ intent: "unassign" }),
			routeContext,
		);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ error: "forbidden" });
	});

	it("maps out-of-workspace operator assignment to 400", async () => {
		assignConversationToOperatorMock.mockRejectedValueOnce(
			new Error("assign conversation conv-1: operator_not_workspace_member"),
		);
		const { PATCH } = await import("./route");
		const operatorId = "11111111-1111-4111-8111-111111111111";
		const response = await PATCH(
			makeRequest({ intent: "assign", operatorId }),
			routeContext,
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			error: "operator_not_workspace_member",
		});
	});

	it("maps missing conversations to 404", async () => {
		unassignConversationFromOperatorMock.mockRejectedValueOnce(
			new Error("unassign conversation conv-1: not found"),
		);
		const { PATCH } = await import("./route");
		const response = await PATCH(
			makeRequest({ intent: "unassign" }),
			routeContext,
		);
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({
			error: "conversation_not_found",
		});
	});

	it("returns 500 for unexpected failures", async () => {
		assignConversationToOperatorMock.mockRejectedValueOnce(
			new Error("db_down"),
		);
		const { PATCH } = await import("./route");
		const operatorId = "11111111-1111-4111-8111-111111111111";
		const response = await PATCH(
			makeRequest({ intent: "assign", operatorId }),
			routeContext,
		);
		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({ error: "assignment_failed" });
	});

	it("returns explicit intent hint for empty payload object", async () => {
		const { PATCH } = await import("./route");
		const response = await PATCH(makeRequest({}), routeContext);
		expect(response.status).toBe(400);
		const payload = await response.json();
		expect(payload.error).toBe("explicit_assignment_intent_required");
		expect(payload.hint).toMatch(/remove_assignee/);
	});
});
