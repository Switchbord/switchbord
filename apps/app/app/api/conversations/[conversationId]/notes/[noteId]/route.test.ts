// BORD-1105: the conversation notes panel edits (PATCH) and deletes (DELETE)
// notes through /api/conversations/[conversationId]/notes/[noteId]. That route
// did not exist, so both actions returned 404. Pin the route contract: the
// session's workspace and user scope the mutation, and a note outside that
// scope is a 404.

import { beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const updateConversationNoteMock = vi.hoisted(() => vi.fn());
const deleteConversationNoteMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));
vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	updateConversationNote: updateConversationNoteMock,
	deleteConversationNote: deleteConversationNoteMock,
}));
vi.mock("@repo/observability/error", () => ({
	captureException: captureExceptionMock,
}));

import { DELETE, PATCH } from "./route";

const ADMIN = { admin: true };
const USER_ID = "user-1";
const WORKSPACE_ID = "ws-1";

const context = (conversationId = "conv-1", noteId = "note-1") => ({
	params: Promise.resolve({ conversationId, noteId }),
});

const patchRequest = (body: unknown) =>
	new Request(
		"https://app.switchbord.ai/api/conversations/conv-1/notes/note-1",
		{
			method: "PATCH",
			headers: { "Content-Type": "application/json" },
			body: typeof body === "string" ? body : JSON.stringify(body),
		},
	);

const deleteRequest = () =>
	new Request(
		"https://app.switchbord.ai/api/conversations/conv-1/notes/note-1",
		{
			method: "DELETE",
		},
	);

const NOTE = {
	id: "note-1",
	workspace_id: WORKSPACE_ID,
	conversation_id: "conv-1",
	author_id: USER_ID,
	body: "Edited note",
	deleted_at: null,
	created_at: "2026-05-03T11:18:00.000Z",
	updated_at: "2026-05-03T12:00:00.000Z",
	author_name: "Ada Operator",
	author_avatar: null,
};

beforeEach(() => {
	authMock.mockReset().mockResolvedValue({
		userId: USER_ID,
		user: { email: "operator@example.com", email_confirmed_at: "2026-01-01" },
	});
	resolveAccessMock.mockReset().mockResolvedValue({
		status: "active",
		workspace: { id: WORKSPACE_ID },
	});
	createAdminClientMock.mockReset().mockReturnValue(ADMIN);
	updateConversationNoteMock.mockReset().mockResolvedValue(NOTE);
	deleteConversationNoteMock.mockReset().mockResolvedValue(true);
	captureExceptionMock.mockReset();
});

describe("PATCH /api/conversations/[conversationId]/notes/[noteId]", () => {
	it("edits the caller's note in the session workspace (200)", async () => {
		const response = await PATCH(
			patchRequest({ body: "  Edited note  " }),
			context(),
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ note: NOTE });
		expect(updateConversationNoteMock).toHaveBeenCalledWith(
			ADMIN,
			WORKSPACE_ID,
			"note-1",
			"Edited note",
			{ conversationId: "conv-1", authorId: USER_ID },
		);
	});

	it("returns 404 when the note is not in the caller's workspace or not theirs", async () => {
		updateConversationNoteMock.mockResolvedValue(null);

		const response = await PATCH(patchRequest({ body: "Edited" }), context());

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "note_not_found" });
	});

	it.each([
		["an empty body", { body: "   " }, "invalid_body"],
		["a non-string body", { body: 42 }, "invalid_body"],
		["malformed JSON", "{not json", "invalid_body"],
		["a body over 10000 chars", { body: "x".repeat(10001) }, "body_too_long"],
	])("returns 400 for %s", async (_label, body, error) => {
		const response = await PATCH(patchRequest(body), context());

		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error });
		expect(updateConversationNoteMock).not.toHaveBeenCalled();
	});

	it("returns 401 without a session and 403 without workspace access", async () => {
		authMock.mockResolvedValueOnce({ userId: null });
		const unauthenticated = await PATCH(patchRequest({ body: "x" }), context());
		expect(unauthenticated.status).toBe(401);

		resolveAccessMock.mockResolvedValueOnce({
			status: "pending",
			workspace: null,
		});
		const forbidden = await PATCH(patchRequest({ body: "x" }), context());
		expect(forbidden.status).toBe(403);

		expect(updateConversationNoteMock).not.toHaveBeenCalled();
	});

	it("returns 500 and reports unexpected adapter errors", async () => {
		updateConversationNoteMock.mockRejectedValue(new Error("db down"));

		const response = await PATCH(patchRequest({ body: "x" }), context());

		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({ error: "note_update_failed" });
		expect(captureExceptionMock).toHaveBeenCalled();
	});
});

describe("DELETE /api/conversations/[conversationId]/notes/[noteId]", () => {
	it("deletes the caller's note in the session workspace (200)", async () => {
		const response = await DELETE(deleteRequest(), context());

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ deleted: true });
		expect(deleteConversationNoteMock).toHaveBeenCalledWith(
			ADMIN,
			WORKSPACE_ID,
			"note-1",
			{ conversationId: "conv-1", authorId: USER_ID },
		);
	});

	it("returns 404 when the note is not in the caller's workspace or not theirs", async () => {
		deleteConversationNoteMock.mockResolvedValue(false);

		const response = await DELETE(deleteRequest(), context());

		expect(response.status).toBe(404);
		expect(await response.json()).toEqual({ error: "note_not_found" });
	});

	it("returns 400 for an invalid note id", async () => {
		const response = await DELETE(deleteRequest(), context("conv-1", "   "));

		expect(response.status).toBe(400);
		expect(deleteConversationNoteMock).not.toHaveBeenCalled();
	});

	it("returns 401 without a session", async () => {
		authMock.mockResolvedValueOnce({ userId: null });

		const response = await DELETE(deleteRequest(), context());

		expect(response.status).toBe(401);
		expect(deleteConversationNoteMock).not.toHaveBeenCalled();
	});
});
