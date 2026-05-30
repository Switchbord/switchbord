import { auth } from "@repo/auth/server";
import { listConversations } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const RECENT_LIMIT = 10;

/**
 * Resolve workspace-scoped access using the same pattern as the inbox routes.
 * Throws on auth/forbidden so the GET handler can map to HTTP responses.
 */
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

export const GET = async () => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const conversations = await listConversations(50, 0, workspaceId);

		// listConversations is already ordered by lastMessageAt desc in the
		// adapter, but defensively re-sort by updatedAt-equivalent and slice.
		const sorted = [...conversations].sort((a, b) => {
			const at = new Date(a.lastMessageAt).getTime();
			const bt = new Date(b.lastMessageAt).getTime();
			return bt - at;
		});

		const recents = sorted.slice(0, RECENT_LIMIT).map((conversation) => {
			const lastMessage =
				conversation.messages[conversation.messages.length - 1];
			return {
				id: conversation.id,
				contactName: conversation.contact.name,
				preview: lastMessage?.body ?? conversation.subject ?? "",
				updatedAt: conversation.lastMessageAt,
			};
		});

		return NextResponse.json({ conversations: recents });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		captureException(error);
		return NextResponse.json(
			{ error: "recent_conversations_failed" },
			{ status: 500 },
		);
	}
};
