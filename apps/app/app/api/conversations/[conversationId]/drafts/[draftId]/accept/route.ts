import { auth } from "@repo/auth/server";
import {
	claimAcceptDraftInSupabase,
	createAdminClient,
	getGbAgentAccessDecision,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import {
	type GbAgentDraftGateRecord,
	resolveGbAgentDraftGateMode,
} from "@/lib/gb-agent-draft-gates";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const resolveAuthorLabel = (
	metadata: Record<string, unknown> | undefined,
	email: string | undefined,
) => {
	const firstName =
		typeof metadata?.first_name === "string" ? metadata.first_name.trim() : "";
	const lastName =
		typeof metadata?.last_name === "string" ? metadata.last_name.trim() : "";
	const fullName = [firstName, lastName].filter(Boolean).join(" ");
	if (fullName) return fullName;
	for (const key of ["full_name", "name", "display_name"]) {
		const value = metadata?.[key];
		if (typeof value === "string" && value.trim()) return value.trim();
	}
	return email?.split("@")[0] || "Operator";
};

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

	return {
		userId: authState.userId,
		workspaceId: access.workspace.id,
		authorLabel: resolveAuthorLabel(
			authState.user?.user_metadata as Record<string, unknown> | undefined,
			authState.user?.email,
		),
	};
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
): Promise<DraftGateRecord | null> => {
	const draft = await loadDraftForGate(admin, input);
	const mode = resolveGbAgentDraftGateMode(draft);
	if (!mode) return draft;
	const decision = await getGbAgentAccessDecision({
		workspaceId: input.workspaceId,
		userId: input.userId,
		mode,
	});
	if (!decision.allowed) {
		throw new Error("gb_agent_access_denied");
	}
	return draft;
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

export const POST = async (request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId, authorLabel } = await resolveInboxAccess();
		const { conversationId, draftId } = await context.params;
		const normalizedConversationId = validateId(
			conversationId,
			"conversation_id",
		);
		const normalizedDraftId = validateId(draftId, "draft_id");

		const admin = createAdminClient();
		const draft = await assertGbAgentDraftAccess(admin, {
			workspaceId,
			conversationId: normalizedConversationId,
			draftId: normalizedDraftId,
			userId,
		});

		// Hard-block: human_review drafts are operator handoff packets, never
		// sendable. This gate runs AFTER the access decision (so denied users
		// still see 403 first) but BEFORE the claim RPC (so the DB never sees
		// an attempt to transition a human_review row to accepted).
		if (draft?.route === "human_review") {
			return NextResponse.json(
				{ error: "human_review_not_sendable" },
				{ status: 409 },
			);
		}

		// B3: parse the operator's final content defensively and AFTER the
		// human_review hard-block. Bodyless POSTs (and the existing gate tests)
		// must NOT 500 here — a missing/invalid body simply means "send the
		// stored draft body" (unmodified accept).
		let finalContent: string | undefined;
		try {
			const body = await request.clone().json();
			if (typeof body?.finalContent === "string") {
				const value = body.finalContent;
				if (value.trim() && value.length <= 8000) {
					finalContent = value;
				}
			}
		} catch {
			// bodyless / invalid JSON POST — sent_unmodified
		}

		// Claim-safe accept: atomically check pending status and transition.
		// Returns already_accepted if another concurrent call already accepted this draft,
		// preventing duplicate outbound messages.
		const claimResult = await claimAcceptDraftInSupabase(admin, {
			workspaceId,
			conversationId: normalizedConversationId,
			draftId: normalizedDraftId,
			userId,
			authorLabel,
			...(finalContent !== undefined ? { finalContent } : {}),
		});

		if (claimResult.action === "not_found") {
			return NextResponse.json({ error: "draft_not_found" }, { status: 404 });
		}

		if (claimResult.action === "already_accepted") {
			// Idempotent — draft was already accepted; return 200 without creating a new message.
			return NextResponse.json(
				{
					ok: true,
					alreadyAccepted: true,
					draftId: claimResult.draftId,
					messageId: claimResult.messageId,
				},
				{ status: 200 },
			);
		}

		if (claimResult.action === "send_blocked") {
			return NextResponse.json(
				{ error: "draft_send_blocked", detail: claimResult.reason },
				{ status: 409 },
			);
		}

		if (claimResult.action === "not_pending") {
			return NextResponse.json({ error: "draft_not_pending" }, { status: 409 });
		}

		// claimResult.action === "accepted" — the database RPC owns the entire
		// transaction: draft transition, outbound message insert, outbox enqueue,
		// audit metadata, AND outcome telemetry. The route must not append/queue
		// anything itself; it only echoes the outcome the RPC computed.
		return NextResponse.json(
			{ messageId: claimResult.messageId, outcome: claimResult.outcome },
			{ status: 201 },
		);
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
		console.error("[drafts-accept] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "draft_accept_failed" }, { status: 500 });
	}
};
