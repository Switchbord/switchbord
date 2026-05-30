import { auth } from "@repo/auth/server";
import {
	createAdminClient,
	getGbAgentAccessDecision,
	rejectDraftInSupabase,
} from "@repo/database";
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

type DraftGateRecord = GbAgentDraftGateRecord;

const loadDraftForGate = async (
	admin: ReturnType<typeof createAdminClient>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		readonly draftId: string;
	},
): Promise<DraftGateRecord | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: message_drafts is not in generated DB types yet.
	const result = await (admin as any)
		.from("message_drafts")
		.select("route, metadata")
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.eq("id", input.draftId)
		.maybeSingle();
	if (result.error)
		throw new Error(`load gb-agent draft gate: ${result.error.message}`);
	return (result.data ?? null) as DraftGateRecord | null;
};

const assertGbAgentDraftAccess = async (
	admin: ReturnType<typeof createAdminClient>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		readonly draftId: string;
		readonly userId: string;
	},
) => {
	const draft = await loadDraftForGate(admin, input);
	const mode = resolveGbAgentDraftGateMode(draft);
	if (!mode) return;
	const decision = await getGbAgentAccessDecision({
		workspaceId: input.workspaceId,
		userId: input.userId,
		mode,
	});
	if (!decision.allowed) {
		throw new Error("gb_agent_access_denied");
	}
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

const MAX_REASON_LENGTH = 1000;

export const POST = async (request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId } = await resolveInboxAccess();
		const { conversationId, draftId } = await context.params;
		const normalizedConversationId = validateId(
			conversationId,
			"conversation_id",
		);
		const normalizedDraftId = validateId(draftId, "draft_id");

		// Parse optional rejection reason from request body
		let reason: string | undefined;
		try {
			const body = await request.json();
			if (typeof body?.reason === "string" && body.reason.trim()) {
				reason = body.reason.trim().slice(0, MAX_REASON_LENGTH);
			}
		} catch {
			// No body or invalid JSON — reason stays undefined
		}

		const admin = createAdminClient();
		await assertGbAgentDraftAccess(admin, {
			workspaceId,
			conversationId: normalizedConversationId,
			draftId: normalizedDraftId,
			userId,
		});

		// Use the canonical adapter — keeps all reject logic in one place and
		// ensures future fixes to rejectDraftInSupabase are reflected here.
		const result = await rejectDraftInSupabase(admin, {
			workspaceId,
			conversationId: normalizedConversationId,
			draftId: normalizedDraftId,
			userId,
			reason,
		});

		if (result.action === "not_found_or_not_pending") {
			return NextResponse.json(
				{ error: "draft_not_found_or_not_pending" },
				{ status: 409 },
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
		if (error instanceof Error && error.message === "gb_agent_access_denied") {
			return NextResponse.json(
				{ error: "gb_agent_access_denied" },
				{ status: 403 },
			);
		}
		if (
			error instanceof Error &&
			(error.message === "invalid_conversation_id" ||
				error.message === "invalid_draft_id")
		) {
			return NextResponse.json({ error: error.message }, { status: 400 });
		}
		console.error("[drafts-reject] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "draft_reject_failed" }, { status: 500 });
	}
};
