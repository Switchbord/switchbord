import { auth } from "@repo/auth/server";
import { createAdminClient, getGbAgentAccessDecision } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import {
	type GbAgentDraftGateRecord,
	resolveGbAgentDraftGateMode,
} from "@/lib/gb-agent-draft-gates";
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

type DraftRecord = GbAgentDraftGateRecord;

const filterGbAgentDraftsForAccess = async (
	drafts: readonly DraftRecord[],
	input: { readonly workspaceId: string; readonly userId: string },
) => {
	const needsDraftReply = drafts.some(
		(draft) => resolveGbAgentDraftGateMode(draft) === "draft_reply",
	);
	const needsHumanReview = drafts.some(
		(draft) => resolveGbAgentDraftGateMode(draft) === "human_review_preview",
	);
	const [draftReplyDecision, humanReviewDecision] = await Promise.all([
		needsDraftReply
			? getGbAgentAccessDecision({
					workspaceId: input.workspaceId,
					userId: input.userId,
					mode: "draft_reply",
				})
			: Promise.resolve(null),
		needsHumanReview
			? getGbAgentAccessDecision({
					workspaceId: input.workspaceId,
					userId: input.userId,
					mode: "human_review_preview",
				})
			: Promise.resolve(null),
	]);
	return drafts.filter((draft) => {
		const mode = resolveGbAgentDraftGateMode(draft);
		if (!mode) return true;
		return mode === "human_review_preview"
			? humanReviewDecision?.allowed === true
			: draftReplyDecision?.allowed === true;
	});
};

const validateConversationId = (conversationId: string) => {
	const normalized = conversationId.trim();
	if (!normalized || normalized.length > 128) {
		throw new Error("invalid_conversation_id");
	}
	return normalized;
};

export const GET = async (_request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId } = await resolveInboxAccess();
		const { conversationId } = await context.params;
		const normalizedConversationId = validateConversationId(conversationId);

		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: message_drafts not in generated types yet
		const result = await (admin as any)
			.from("message_drafts")
			.select(
				"id, conversation_id, workspace_id, source, agent_id, content, proposed_at, status, metadata, inbound_message_id, route, intent, confidence, handoff_reason",
			)
			.eq("conversation_id", normalizedConversationId)
			.eq("workspace_id", workspaceId)
			.eq("status", "pending")
			.order("proposed_at", { ascending: false });

		if (result.error) {
			throw new Error(`list message drafts: ${result.error.message}`);
		}

		const drafts = await filterGbAgentDraftsForAccess(
			(result.data ?? []) as DraftRecord[],
			{ workspaceId, userId },
		);
		return NextResponse.json({ drafts });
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
		captureException(error);
		return NextResponse.json({ error: "drafts_list_failed" }, { status: 500 });
	}
};
