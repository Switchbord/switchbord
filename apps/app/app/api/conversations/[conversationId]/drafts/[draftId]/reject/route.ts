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
		readonly draftId: string;
	}>;
}

const validateId = (value: string, label: string) => {
	const normalized = value.trim();
	if (!normalized || normalized.length > 128) {
		throw new Error(`invalid_${label}`);
	}
	return normalized;
};

export const POST = async (_request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId } = await resolveInboxAccess();
		const { conversationId, draftId } = await context.params;
		const normalizedConversationId = validateId(
			conversationId,
			"conversation_id",
		);
		const normalizedDraftId = validateId(draftId, "draft_id");

		const admin = createAdminClient();

		const acceptedAt = new Date().toISOString();
		// biome-ignore lint/suspicious/noExplicitAny: message_drafts not in generated types yet
		const update = await (admin as any)
			.from("message_drafts")
			.update({
				status: "rejected",
				accepted_by: userId,
				accepted_at: acceptedAt,
			})
			.eq("id", normalizedDraftId)
			.eq("workspace_id", workspaceId)
			.eq("conversation_id", normalizedConversationId)
			.eq("status", "pending")
			.select("id")
			.maybeSingle();

		if (update.error) {
			throw new Error(`reject draft: ${update.error.message}`);
		}

		if (!update.data) {
			return NextResponse.json(
				{ error: "draft_not_found_or_not_pending" },
				{ status: 404 },
			);
		}

		return NextResponse.json({ ok: true });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (
			error instanceof Error &&
			(error.message === "invalid_conversation_id" ||
				error.message === "invalid_draft_id")
		) {
			return NextResponse.json({ error: error.message }, { status: 400 });
		}
		console.error("[drafts-reject] Error:", error);
		return NextResponse.json({ error: "draft_reject_failed" }, { status: 500 });
	}
};
