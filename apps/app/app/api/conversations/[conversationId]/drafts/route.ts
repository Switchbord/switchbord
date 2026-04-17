import { auth } from "@repo/auth/server";
import {
	createAdminClient,
	getWorkspaceContext,
	resolveOperatorWorkspaceAccess,
} from "@repo/database";
import { NextResponse } from "next/server";

const resolveInboxAccess = async () => {
	const authState = await auth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const [access, workspaceContext] = await Promise.all([
		resolveOperatorWorkspaceAccess({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		}),
		getWorkspaceContext(),
	]);

	if (access.status !== "active" || !access.workspace) {
		throw new Error("forbidden");
	}

	if (access.workspace.id !== workspaceContext.id) {
		throw new Error("forbidden");
	}

	return { userId: authState.userId, workspaceId: access.workspace.id };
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

		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: message_drafts not in generated types yet
		const result = await (admin as any)
			.from("message_drafts")
			.select(
				"id, conversation_id, workspace_id, source, agent_id, content, proposed_at, status, metadata",
			)
			.eq("conversation_id", normalizedConversationId)
			.eq("workspace_id", workspaceId)
			.eq("status", "pending")
			.order("proposed_at", { ascending: false });

		if (result.error) {
			throw new Error(`list message drafts: ${result.error.message}`);
		}

		return NextResponse.json({ drafts: result.data ?? [] });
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
		console.error("[drafts-list] Error:", error);
		return NextResponse.json({ error: "drafts_list_failed" }, { status: 500 });
	}
};
