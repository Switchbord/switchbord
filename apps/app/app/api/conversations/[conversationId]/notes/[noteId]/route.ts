/**
 * BORD-1105: edit (PATCH) and soft-delete (DELETE) one internal note.
 *
 * The conversation notes panel has always called these endpoints, but the
 * route file was missing, so both actions returned 404. The mutation is
 * scoped to the session's workspace, the conversation in the URL and the
 * note's author; anything outside that scope is a 404 so other workspaces
 * cannot probe note ids. An id that is not a UUID is the same 404.
 */

import {
	createAdminClient,
	deleteConversationNote,
	updateConversationNote,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import {
	isUuid,
	noteClientErrorResponse,
	resolveInboxAccess,
	validateBody,
	validateId,
} from "../note-route-helpers";

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
		readonly noteId: string;
	}>;
}

const notFound = () =>
	NextResponse.json({ error: "note_not_found" }, { status: 404 });

const readPayloadBody = async (request: Request): Promise<unknown> => {
	try {
		const payload = (await request.json()) as { body?: unknown } | null;
		return payload?.body;
	} catch {
		throw new Error("invalid_body");
	}
};

export const PATCH = async (request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId } = await resolveInboxAccess();
		const { conversationId, noteId } = await context.params;
		const normalizedConversationId = validateId(conversationId);
		const normalizedNoteId = validateId(noteId);
		if (!isUuid(normalizedConversationId) || !isUuid(normalizedNoteId)) {
			// Not a uuid, so it cannot name a note: the same 404 as any other miss.
			return notFound();
		}
		const body = validateBody(await readPayloadBody(request));

		const note = await updateConversationNote(
			createAdminClient(),
			workspaceId,
			normalizedNoteId,
			body,
			{ conversationId: normalizedConversationId, authorId: userId },
		);
		if (!note) {
			return notFound();
		}

		return NextResponse.json({ note });
	} catch (error) {
		const clientError = noteClientErrorResponse(error);
		if (clientError) {
			return clientError;
		}
		console.error("[conversation-note-update] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "note_update_failed" }, { status: 500 });
	}
};

export const DELETE = async (_request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId } = await resolveInboxAccess();
		const { conversationId, noteId } = await context.params;
		const normalizedConversationId = validateId(conversationId);
		const normalizedNoteId = validateId(noteId);
		if (!isUuid(normalizedConversationId) || !isUuid(normalizedNoteId)) {
			// Not a uuid, so it cannot name a note: the same 404 as any other miss.
			return notFound();
		}

		const deleted = await deleteConversationNote(
			createAdminClient(),
			workspaceId,
			normalizedNoteId,
			{ conversationId: normalizedConversationId, authorId: userId },
		);
		if (!deleted) {
			return notFound();
		}

		return NextResponse.json({ deleted: true });
	} catch (error) {
		const clientError = noteClientErrorResponse(error);
		if (clientError) {
			return clientError;
		}
		console.error("[conversation-note-delete] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "note_delete_failed" }, { status: 500 });
	}
};
