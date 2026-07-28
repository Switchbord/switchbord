import {
	createAdminClient,
	getConversationById,
	getGbAgentAccessDecision,
	recordDraftWithMeArtifactsInSupabase,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
	MAX_IDENTIFIER_LENGTH,
	parseJsonBody,
	resolveInboxAccess,
	validateIdentifier,
} from "@/lib/gb-agent-connector-request";

export const runtime = "nodejs";

const MAX_TRACE_EVENTS = 200;
const MAX_TRACE_LABEL_LENGTH = 400;
const MAX_FINAL_DRAFT_LENGTH = 8000;

// BORD-740: persist the Draft-with-me (Mode B) reasoning/intermediate
// artifacts + the streamed final draft for the INITIATING operator. This is a
// workspace-scoped, audit-safe write into `responder_runs` (operator-private
// via reviewed_by). It is intentionally separate from the SSE proxy: the panel
// assembles the full trace + final answer client-side and posts it once the
// stream reaches a terminal state. NOTHING here is broadcast — it is a durable
// audit record only.
const artifactsBodySchema = z
	.object({
		inboundMessageId: z.string().trim().min(1).max(MAX_IDENTIFIER_LENGTH),
		sessionId: z.string().trim().min(1).max(MAX_IDENTIFIER_LENGTH),
		status: z.enum(["final", "error", "cancelled"]),
		trace: z
			.array(
				z
					.object({
						label: z.string().trim().min(1).max(MAX_TRACE_LABEL_LENGTH),
						detailType: z.enum(["event", "decision"]),
						status: z.enum(["ok", "warn"]).optional(),
					})
					.strict(),
			)
			.max(MAX_TRACE_EVENTS)
			.default([]),
		finalDraft: z.string().max(MAX_FINAL_DRAFT_LENGTH).optional(),
		handoffReason: z.string().trim().max(MAX_TRACE_LABEL_LENGTH).optional(),
		// Soft-end (PR B): the run's explicit terminal disposition + closed-enum
		// soft-end reason. Optional so an older client bundle (which sends neither)
		// keeps working through a rolling deploy. Closed sets only — no free text.
		terminalDisposition: z
			.enum(["draft", "human_review", "no_reply", "failed"])
			.optional(),
		noReplyReason: z
			.enum([
				"soft_close",
				"not_interested",
				"not_this_year",
				"already_booked",
				"aggravated_stop",
				"low_signal_continuation",
				"explicit_silence",
			])
			.optional(),
		latencyMs: z.number().int().nonnegative().optional(),
	})
	.strict();

interface RouteContext {
	readonly params: Promise<{ readonly conversationId: string }>;
}

export const POST = async (request: Request, context: RouteContext) => {
	try {
		const { userId, workspaceId } = await resolveInboxAccess(request);
		const { conversationId } = await context.params;
		const normalizedConversationId = validateIdentifier(
			conversationId,
			"conversation_id",
		);

		const body = artifactsBodySchema.safeParse(await parseJsonBody(request));
		if (!body.success) {
			return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
		}

		// Same flag gate as the stream proxy: persisting artifacts requires the
		// draft_with_me mode to be allowed for this operator/workspace.
		const accessDecision = await getGbAgentAccessDecision({
			workspaceId,
			userId,
			mode: "draft_with_me",
		});
		if (!accessDecision.allowed) {
			return NextResponse.json(
				{ error: "gb_agent_access_denied", reason: accessDecision.reason },
				{ status: 403 },
			);
		}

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

		const inboundMessage = conversation.messages.find(
			(message) =>
				message.id === body.data.inboundMessageId &&
				message.direction === "inbound",
		);
		if (!inboundMessage) {
			return NextResponse.json(
				{ error: "inbound_message_not_found" },
				{ status: 404 },
			);
		}

		const admin = createAdminClient();
		const result = await recordDraftWithMeArtifactsInSupabase(admin, {
			workspaceId,
			conversationId: normalizedConversationId,
			inboundMessageId: body.data.inboundMessageId,
			operatorUserId: userId,
			sessionId: body.data.sessionId,
			status: body.data.status,
			trace: body.data.trace,
			...(body.data.finalDraft ? { finalDraft: body.data.finalDraft } : {}),
			...(body.data.handoffReason
				? { handoffReason: body.data.handoffReason }
				: {}),
			// Soft-end (PR B): pass the disposition/reason through as bounded
			// artifact metadata. NOT as handoff_reason — a quiet close is not an
			// operator handoff.
			...(body.data.terminalDisposition
				? { terminalDisposition: body.data.terminalDisposition }
				: {}),
			...(body.data.noReplyReason
				? { noReplyReason: body.data.noReplyReason }
				: {}),
			...(typeof body.data.latencyMs === "number"
				? { latencyMs: body.data.latencyMs }
				: {}),
		});

		return NextResponse.json(
			{ action: result.action, runId: result.runId },
			{ status: 200 },
		);
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof Error && error.message === "invalid_json") {
			return NextResponse.json({ error: "invalid_json" }, { status: 400 });
		}
		if (error instanceof Error && error.message === "invalid_conversation_id") {
			return NextResponse.json(
				{ error: "invalid_conversation_id" },
				{ status: 400 },
			);
		}
		captureException(error);
		return NextResponse.json(
			{ error: "draft_with_me_persist_failed" },
			{ status: 500 },
		);
	}
};
