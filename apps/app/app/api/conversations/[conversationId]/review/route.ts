import { auth } from "@repo/auth/server";
import {
	CONVERSATION_REVIEW_LABEL_COLOR,
	CONVERSATION_REVIEW_LABEL_NAME,
	closeConversationReview,
	createAdminClient,
	getConversationReviewAssignedUserIds,
	getOrCreateWorkspaceLabel,
	requestConversationReview,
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

const validateNote = (note: unknown): string => {
	if (typeof note !== "string" || note.trim().length === 0) {
		throw new Error("invalid_note");
	}
	if (note.length > 10000) {
		throw new Error("note_too_long");
	}
	return note.trim();
};

const handleRouteError = (error: unknown, fallback: string) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (
		error instanceof Error &&
		(error.message === "invalid_id" ||
			error.message === "invalid_note" ||
			error.message === "note_too_long" ||
			error.message === "active review not found" ||
			error.message === "conversation not found in workspace")
	) {
		return NextResponse.json({ error: error.message }, { status: 400 });
	}
	if (
		error instanceof Error &&
		error.message === "review closer must be assigned to conversation"
	) {
		return NextResponse.json({ error: error.message }, { status: 403 });
	}
	console.error(`[conversation-review-${fallback}] Error:`, error);
	captureException(error);
	return NextResponse.json({ error: fallback }, { status: 500 });
};

export const POST = async (_request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId } = await resolveInboxAccess();
		const { conversationId } = await context.params;
		const normalizedConversationId = validateId(conversationId);
		const admin = createAdminClient();
		const [review, label] = await Promise.all([
			requestConversationReview(
				admin,
				workspaceId,
				normalizedConversationId,
				userId,
			),
			getOrCreateWorkspaceLabel(
				workspaceId,
				CONVERSATION_REVIEW_LABEL_NAME,
				CONVERSATION_REVIEW_LABEL_COLOR,
			),
		]);
		return NextResponse.json({ label, review }, { status: 201 });
	} catch (error) {
		return handleRouteError(error, "request_failed");
	}
};

export const PATCH = async (request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId } = await resolveInboxAccess();
		const { conversationId } = await context.params;
		const normalizedConversationId = validateId(conversationId);
		const payload = (await request.json().catch(() => null)) as {
			note?: unknown;
		} | null;
		const note = validateNote(payload?.note);
		const admin = createAdminClient();
		const assignedUserIds = await getConversationReviewAssignedUserIds(
			admin,
			workspaceId,
			normalizedConversationId,
		);
		const result = await closeConversationReview(
			admin,
			workspaceId,
			normalizedConversationId,
			userId,
			note,
			assignedUserIds,
		);
		return NextResponse.json(result);
	} catch (error) {
		return handleRouteError(error, "close_failed");
	}
};
