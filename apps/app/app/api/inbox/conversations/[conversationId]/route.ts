import { auth } from "@repo/auth/server";
import { getConversationById, markConversationRead } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { stripClientContextUnlessEnabled } from "@/lib/gb-travio-client-context";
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

export const GET = async (_request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const { conversationId } = await context.params;
		const normalizedConversationId = validateConversationId(conversationId);
		const conversation = await getConversationById(
			normalizedConversationId,
			workspaceId,
		);

		if (!conversation) {
			return NextResponse.json(
				{ error: "conversation_not_found" },
				{ status: 404 },
			);
		}

		if (conversation.unreadCount === 0) {
			return NextResponse.json({
				conversation: stripClientContextUnlessEnabled(
					conversation,
					workspaceId,
				),
			});
		}

		const responseConversation = await markConversationRead(
			normalizedConversationId,
			workspaceId,
		);
		if (!responseConversation) {
			return NextResponse.json(
				{ error: "conversation_not_found" },
				{ status: 404 },
			);
		}

		return NextResponse.json({
			conversation: stripClientContextUnlessEnabled(
				responseConversation,
				workspaceId,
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
