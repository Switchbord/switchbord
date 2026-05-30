import { auth } from "@repo/auth/server";
import {
	createAdminClient,
	createConversationNote,
	getConversationNotes,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const resolveInboxAccess = async () => {
	const authState = await auth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status !== "active" || !access.workspace) {
		throw new Error("forbidden");
	}

	return { userId: authState.userId, workspaceId: access.workspace.id };
};

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
	}>;
}

const validateId = (id: string) => {
	const normalized = id.trim();
	if (!normalized || normalized.length > 128) {
		throw new Error("invalid_id");
	}
	return normalized;
};

const validateBody = (body: unknown): string => {
	if (typeof body !== "string" || body.trim().length === 0) {
		throw new Error("invalid_body");
	}
	if (body.length > 10000) {
		throw new Error("body_too_long");
	}
	return body.trim();
};

export const GET = async (_request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const { conversationId } = await context.params;
		const normalizedConversationId = validateId(conversationId);

		const admin = createAdminClient();
		const notes = await getConversationNotes(
			admin,
			workspaceId,
			normalizedConversationId,
		);

		return NextResponse.json({ notes });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof Error && error.message === "invalid_id") {
			return NextResponse.json({ error: "invalid_id" }, { status: 400 });
		}
		console.error("[conversation-notes-list] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "notes_list_failed" }, { status: 500 });
	}
};

export const POST = async (request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId } = await resolveInboxAccess();
		const { conversationId } = await context.params;
		const normalizedConversationId = validateId(conversationId);

		const payload = (await request.json()) as { body?: unknown };
		const body = validateBody(payload.body);

		const admin = createAdminClient();
		const note = await createConversationNote(
			admin,
			workspaceId,
			normalizedConversationId,
			userId,
			body,
		);

		return NextResponse.json({ note }, { status: 201 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (
			error instanceof Error &&
			(error.message === "invalid_id" ||
				error.message === "invalid_body" ||
				error.message === "body_too_long")
		) {
			return NextResponse.json({ error: error.message }, { status: 400 });
		}
		console.error("[conversation-notes-create] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "note_create_failed" }, { status: 500 });
	}
};
