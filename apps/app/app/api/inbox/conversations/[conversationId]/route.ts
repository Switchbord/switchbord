import { getConversationByIdMarkingRead } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { withConversationContactDisplayMedia } from "@/lib/contact-display";
import { stripClientContextUnlessEnabled } from "@/lib/gb-travio-client-context";
import {
	getRequestAuth,
	getRequestOperatorAccess,
	withInboxServerTiming,
} from "@/lib/request-scope";

const resolveInboxAccess = async () => {
	const authState = await getRequestAuth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await getRequestOperatorAccess({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status !== "active" || !access.workspace) {
		throw new Error("forbidden");
	}

	return { workspaceId: access.workspace.id };
};

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
	}>;
}

const validateConversationId = (conversationId: string) => {
	const normalized = conversationId.trim();
	if (!normalized || normalized.length > 128) {
		throw new Error("invalid_conversation_id");
	}
	return normalized;
};

const getConversationDetail = async (
	_request: Request,
	context: RouteContext,
) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const { conversationId } = await context.params;
		const normalizedConversationId = validateConversationId(conversationId);
		// BORD-1097 (API-04): one hydration; an unread conversation is marked
		// read first and the post-update row is returned, as before.
		const conversation = await getConversationByIdMarkingRead(
			normalizedConversationId,
			workspaceId,
		);

		if (!conversation) {
			return NextResponse.json(
				{ error: "conversation_not_found" },
				{ status: 404 },
			);
		}

		return NextResponse.json({
			conversation: withConversationContactDisplayMedia(
				stripClientContextUnlessEnabled(conversation, workspaceId),
			),
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof Error && error.message === "invalid_conversation_id") {
			return NextResponse.json(
				{ error: "invalid_conversation_id" },
				{ status: 400 },
			);
		}
		captureException(error);
		return NextResponse.json(
			{ error: "inbox_conversation_failed" },
			{ status: 500 },
		);
	}
};

export const GET = withInboxServerTiming(
	"inbox.conversation.detail",
	getConversationDetail,
);
