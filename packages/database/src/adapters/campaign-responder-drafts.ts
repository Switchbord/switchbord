import { randomUUID } from "node:crypto";
import {
	RESPONDER_OUTPUT_V1_VERSION,
	type ResponderOutputV1,
	responderOutputV1Schema,
} from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, TablesInsert } from "../../types";
import { scheduleRealtimeFlushForWorkspace } from "../realtime-relay";
import {
	type CampaignResponderContextResult,
	resolveCampaignResponderContextInSupabase,
} from "./campaign-responder-context";
import {
	isOutboxDoorbellEnabled,
	ringAcceptedDraftDispatchDoorbell,
} from "./outbox-doorbell";
import { syncResponderRunFromDraftReviewInSupabase } from "./responder-run-sync";
import { recordResponderRunProposalInSupabase } from "./responder-runs";

export const CAMPAIGN_RESPONDER_DRAFT_FINALIZER_VERSION =
	"campaign_responder_draft_finalizer_v1" as const;

export const DEFAULT_CAMPAIGN_RESPONDER_AGENT_VERSION =
	"campaign_responder:v1" as const;

export type CampaignResponderExecutorInput = {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly agentId?: string | null;
	readonly agentVersion: string;
	readonly campaignContext: CampaignResponderContextResult;
};

export type CampaignResponderExecutor = (
	input: CampaignResponderExecutorInput,
) => Promise<unknown>;

export type CampaignResponderDraftRunInput = {
	readonly workspaceId: string;
	readonly inboundMessageId: string;
	readonly agentId?: string | null;
	readonly agentVersion?: string;
	readonly executionId?: string;
	readonly campaignContext?: CampaignResponderContextResult;
	readonly executeResponder: CampaignResponderExecutor;
	readonly provider?: string | null;
	readonly model?: string | null;
	readonly configFingerprint?: string | null;
	readonly latencyMs?: number | null;
	readonly inputTokens?: number;
	readonly outputTokens?: number;
	readonly totalTokens?: number;
	readonly costUsdMicros?: number;
};

export type CampaignResponderPolicyDecisions = {
	readonly draftOnly: true;
	readonly externalSendQueued: false;
	readonly consentOk: boolean;
	readonly serviceWindowOpen: boolean;
	readonly needsHumanBeforeRun: boolean;
	readonly needsHumanAfterRun: boolean;
	readonly handoffRequired: boolean;
	readonly routeAllowsDraft: boolean;
	readonly replyDraftCreated: boolean;
	readonly blockedBy: readonly string[];
	readonly idempotency: "unique_index";
};

export type CampaignResponderDraftMetadata = {
	readonly finalizerVersion: typeof CAMPAIGN_RESPONDER_DRAFT_FINALIZER_VERSION;
	readonly responderOutputVersion: typeof RESPONDER_OUTPUT_V1_VERSION;
	readonly idempotencyKey: string;
	readonly inboundMessageId: string;
	readonly executionId: string;
	readonly agentVersion: string;
	readonly route: ResponderOutputV1["route"];
	readonly confidence: number;
	readonly intent: string;
	readonly qualification: ResponderOutputV1["qualification"];
	readonly campaignId: string | null;
	readonly campaignRecipientId: string | null;
	readonly evidenceRefs: ResponderOutputV1["evidenceRefs"];
	readonly attribution: {
		readonly kind: CampaignResponderContextResult["kind"];
		readonly evidence: CampaignResponderContextResult["evidence"];
		readonly campaignId: string | null;
		readonly campaignRecipientId: string | null;
		readonly campaignSlug: string | null;
		readonly candidateCampaigns: CampaignResponderContextResult["candidateCampaigns"];
	};
	readonly handoff: ResponderOutputV1["handoff"];
	readonly needsHuman: boolean;
	readonly policyDecisions: CampaignResponderPolicyDecisions;
};

export type CampaignResponderDraftRunResult = {
	readonly action: "created_draft" | "duplicate_skipped" | "skipped_no_draft";
	readonly draftId: string | null;
	readonly idempotencyKey: string;
	readonly executionId: string;
	readonly route?: ResponderOutputV1["route"];
	readonly metadata?: CampaignResponderDraftMetadata;
	readonly blockedBy?: readonly string[];
};

// ── Accept/reject helpers ─────────────────────────────────────────────────────

export type ClaimAcceptDraftInput = {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly draftId: string;
	readonly userId: string;
	readonly authorLabel?: string;
	// Slice 4: operator's final composed body. Only forwarded to the RPC when
	// present; the RPC falls back to the stored draft body otherwise (which maps
	// to the unmodified 'accepted' outcome).
	readonly finalContent?: string;
};

export type ClaimAcceptDraftResult =
	| {
			readonly action: "claimed" | "accepted";
			readonly draftId: string;
			readonly content?: string;
			readonly messageId: string;
			readonly outboxJobId: string;
			// Slice 4 outcome telemetry echoed back from the RPC.
			readonly outcome: "accepted" | "accepted_edited";
			readonly edited: boolean;
			readonly editDistance?: number;
			readonly editDistanceRatio?: number;
	  }
	| {
			readonly action: "already_accepted";
			readonly draftId: string;
			readonly messageId: string;
			readonly outboxJobId: string;
	  }
	| {
			readonly action: "send_blocked";
			readonly draftId: string;
			readonly reason: string;
	  }
	| { readonly action: "not_pending" }
	| { readonly action: "not_found" };

export type RejectDraftInput = {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly draftId: string;
	readonly userId: string;
	readonly reason?: string;
};

export type RejectDraftResult =
	| { readonly action: "rejected"; readonly draftId: string }
	| { readonly action: "not_found_or_not_pending" };

// ── Internal types ────────────────────────────────────────────────────────────

type ExistingDraftRow = {
	readonly id: string;
	readonly idempotency_key?: string | null;
};

const createIdempotencyKey = (input: {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly agentVersion: string;
}): string =>
	[
		CAMPAIGN_RESPONDER_DRAFT_FINALIZER_VERSION,
		input.workspaceId,
		input.conversationId,
		input.inboundMessageId,
		input.agentVersion,
	].join(":");

const findExistingByIdempotencyKey = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly idempotencyKey: string;
	},
): Promise<ExistingDraftRow | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: new columns pending type regeneration
	const result = await (admin as any)
		.from("message_drafts")
		.select("id, idempotency_key")
		.eq("workspace_id", input.workspaceId)
		.eq("idempotency_key", input.idempotencyKey)
		.maybeSingle();

	if (result.error) {
		throw new Error(
			`campaign responder draft: read existing draft by idempotency key: ${result.error.message}`,
		);
	}
	return (result.data as ExistingDraftRow | null) ?? null;
};

const isUniqueConstraintViolation = (error: {
	code?: string;
	message?: string;
}): boolean => error.code === "23505";

const getPreExecutionBlocks = (
	context: CampaignResponderContextResult,
): readonly string[] => [
	...(context.consentOk ? [] : ["consent_not_ok"]),
	...(context.needsHuman ? ["needs_human_before_run"] : []),
];

const buildPolicyDecisions = (input: {
	readonly context: CampaignResponderContextResult;
	readonly output: ResponderOutputV1;
	readonly replyDraftCreated: boolean;
}): CampaignResponderPolicyDecisions => {
	const handoffRequired =
		input.output.handoff.required || input.output.route === "human_review";
	const routeAllowsDraft =
		input.output.route === "draft_reply" ||
		input.output.route === "human_review";
	const blockedBy = [
		...(input.context.consentOk ? [] : ["consent_not_ok"]),
		...(input.context.needsHuman ? ["needs_human_before_run"] : []),
		...(routeAllowsDraft ? [] : [`route_${input.output.route}`]),
		...(input.output.replyDraft ? [] : ["missing_reply_draft"]),
	];

	return {
		draftOnly: true,
		externalSendQueued: false,
		consentOk: input.context.consentOk,
		serviceWindowOpen: input.context.serviceWindowOpen,
		needsHumanBeforeRun: input.context.needsHuman,
		needsHumanAfterRun: input.context.needsHuman || handoffRequired,
		handoffRequired,
		routeAllowsDraft,
		replyDraftCreated: input.replyDraftCreated,
		blockedBy,
		idempotency: "unique_index",
	};
};

const buildMetadata = (input: {
	readonly context: CampaignResponderContextResult;
	readonly output: ResponderOutputV1;
	readonly idempotencyKey: string;
	readonly executionId: string;
	readonly agentVersion: string;
	readonly policyDecisions: CampaignResponderPolicyDecisions;
}): CampaignResponderDraftMetadata => {
	const campaignId = input.context.campaign?.id ?? null;
	const campaignRecipientId = input.context.campaignRecipient?.id ?? null;
	return {
		finalizerVersion: CAMPAIGN_RESPONDER_DRAFT_FINALIZER_VERSION,
		responderOutputVersion: RESPONDER_OUTPUT_V1_VERSION,
		idempotencyKey: input.idempotencyKey,
		inboundMessageId: input.context.inbound.id,
		executionId: input.executionId,
		agentVersion: input.agentVersion,
		route: input.output.route,
		confidence: input.output.confidence,
		intent: input.output.intent,
		qualification: input.output.qualification,
		campaignId,
		campaignRecipientId,
		evidenceRefs: input.output.evidenceRefs,
		attribution: {
			kind: input.context.kind,
			evidence: input.context.evidence,
			campaignId,
			campaignRecipientId,
			campaignSlug: input.context.campaignSlug,
			candidateCampaigns: input.context.candidateCampaigns,
		},
		handoff: input.output.handoff,
		needsHuman: input.policyDecisions.needsHumanAfterRun,
		policyDecisions: input.policyDecisions,
	};
};

const parseResponderOutput = (rawOutput: unknown): ResponderOutputV1 => {
	const parsed = responderOutputV1Schema.safeParse(rawOutput);
	if (!parsed.success) {
		throw new Error(
			`invalid campaign responder output: ${parsed.error.issues
				.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
				.join("; ")}`,
		);
	}
	return parsed.data;
};

const createBlockedResponderOutput = (
	reason: "consent_not_ok" | "needs_human_before_run",
): ResponderOutputV1 => ({
	version: RESPONDER_OUTPUT_V1_VERSION,
	route: reason === "consent_not_ok" ? "opt_out" : "human_review",
	intent: reason,
	confidence: 1,
	qualification: {
		status: "unknown",
		interestLevel: "unknown",
		bookingStatus: "unknown",
		requestedFollowUp: false,
		reasons: [reason],
	},
	handoff: {
		required: true,
		reason: reason === "needs_human_before_run" ? "needs_human" : "opt_out",
	},
	evidenceRefs: [{ type: "message", id: reason }],
});

const markConversationNeedsHuman = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly conversationId: string },
): Promise<void> => {
	const result = await admin
		.from("conversations")
		.update({ needs_human: true })
		.eq("workspace_id", input.workspaceId)
		.eq("id", input.conversationId);

	if (result.error) {
		throw new Error(
			`campaign responder draft: mark conversation needs_human: ${result.error.message}`,
		);
	}
};

const shouldCreateReplyDraft = (input: {
	readonly context: CampaignResponderContextResult;
	readonly output: ResponderOutputV1;
}): boolean => {
	if (!input.context.consentOk) return false;
	if (input.context.needsHuman && input.output.route !== "human_review")
		return false;
	if (
		input.output.route !== "draft_reply" &&
		input.output.route !== "human_review"
	) {
		return false;
	}
	return typeof input.output.replyDraft === "string";
};

const recordCampaignResponderRun = async (
	admin: SupabaseClient<Database>,
	input: CampaignResponderDraftRunInput,
	args: {
		readonly idempotencyKey: string;
		readonly executionId: string;
		readonly agentVersion: string;
		readonly output: ResponderOutputV1;
		readonly context: CampaignResponderContextResult;
		readonly draftId: string | null;
		readonly finalizerAction:
			| "created_draft"
			| "duplicate_skipped"
			| "skipped_no_draft";
		readonly policyDecisions: CampaignResponderPolicyDecisions;
	},
) => {
	await recordResponderRunProposalInSupabase(admin, {
		workspaceId: input.workspaceId,
		conversationId: args.context.inbound.conversationId,
		inboundMessageId: input.inboundMessageId,
		idempotencyKey: args.idempotencyKey,
		responderType: "campaign",
		finalizerVersion: CAMPAIGN_RESPONDER_DRAFT_FINALIZER_VERSION,
		responderOutputVersion: RESPONDER_OUTPUT_V1_VERSION,
		agentId: input.agentId ?? null,
		draftId: args.draftId,
		agentVersion: args.agentVersion,
		finalizerAction: args.finalizerAction,
		route: args.output.route,
		intent: args.output.intent,
		confidence: args.output.confidence,
		provider: input.provider ?? null,
		model: input.model ?? null,
		configFingerprint: input.configFingerprint ?? null,
		qualification: args.output.qualification,
		attribution: buildMetadata({
			context: args.context,
			output: args.output,
			idempotencyKey: args.idempotencyKey,
			executionId: args.executionId,
			agentVersion: args.agentVersion,
			policyDecisions: args.policyDecisions,
		}).attribution,
		policyDecisions: args.policyDecisions,
		blockedReasons: args.policyDecisions.blockedBy,
		handoffRequired: args.policyDecisions.handoffRequired,
		handoffReason:
			args.output.handoff.reason === "none" ? null : args.output.handoff.reason,
		latencyMs: input.latencyMs ?? null,
		inputTokens: input.inputTokens,
		outputTokens: input.outputTokens,
		totalTokens: input.totalTokens,
		costUsdMicros: input.costUsdMicros,
		metadata: { executionId: args.executionId, responderOutput: args.output },
	});
};

export const runCampaignResponderDraftInSupabase = async (
	admin: SupabaseClient<Database>,
	input: CampaignResponderDraftRunInput,
): Promise<CampaignResponderDraftRunResult> => {
	const agentVersion =
		input.agentVersion ?? DEFAULT_CAMPAIGN_RESPONDER_AGENT_VERSION;
	const executionId = input.executionId ?? randomUUID();
	const campaignContext =
		input.campaignContext ??
		(await resolveCampaignResponderContextInSupabase(admin, {
			workspaceId: input.workspaceId,
			inboundMessageId: input.inboundMessageId,
		}));

	if (campaignContext.workspaceId !== input.workspaceId) {
		throw new Error(
			`campaign responder draft: context workspace ${campaignContext.workspaceId} does not match requested workspace ${input.workspaceId}`,
		);
	}
	if (campaignContext.inbound.id !== input.inboundMessageId) {
		throw new Error(
			`campaign responder draft: resolved inbound ${campaignContext.inbound.id} does not match requested inbound ${input.inboundMessageId}`,
		);
	}
	if (input.campaignContext) {
		const dbContext = await resolveCampaignResponderContextInSupabase(admin, {
			workspaceId: input.workspaceId,
			inboundMessageId: input.inboundMessageId,
		});
		if (
			dbContext.inbound.conversationId !==
				campaignContext.inbound.conversationId ||
			dbContext.inbound.contactId !== campaignContext.inbound.contactId
		) {
			throw new Error(
				"campaign responder draft: supplied context does not match the database-resolved inbound conversation/contact",
			);
		}
	}

	const idempotencyKey = createIdempotencyKey({
		workspaceId: input.workspaceId,
		conversationId: campaignContext.inbound.conversationId,
		inboundMessageId: input.inboundMessageId,
		agentVersion,
	});

	// Fast-path: check for existing draft via the new first-class idempotency_key column
	const existing = await findExistingByIdempotencyKey(admin, {
		workspaceId: input.workspaceId,
		idempotencyKey,
	});
	if (existing) {
		return {
			action: "duplicate_skipped",
			draftId: existing.id,
			idempotencyKey,
			executionId,
		};
	}

	const preExecutionBlocks = getPreExecutionBlocks(campaignContext);
	const output =
		preExecutionBlocks.length > 0
			? createBlockedResponderOutput(
					(preExecutionBlocks[0] ?? "consent_not_ok") as
						| "consent_not_ok"
						| "needs_human_before_run",
				)
			: parseResponderOutput(
					await input.executeResponder({
						workspaceId: input.workspaceId,
						conversationId: campaignContext.inbound.conversationId,
						inboundMessageId: input.inboundMessageId,
						agentId: input.agentId,
						agentVersion,
						campaignContext,
					}),
				);

	const createDraft =
		preExecutionBlocks.length === 0 &&
		shouldCreateReplyDraft({
			context: campaignContext,
			output,
		});
	const policyDecisions = buildPolicyDecisions({
		context: campaignContext,
		output,
		replyDraftCreated: createDraft,
	});
	const metadata = buildMetadata({
		context: campaignContext,
		output,
		idempotencyKey,
		executionId,
		agentVersion,
		policyDecisions,
	});

	if (policyDecisions.needsHumanAfterRun && !campaignContext.needsHuman) {
		await markConversationNeedsHuman(admin, {
			workspaceId: input.workspaceId,
			conversationId: campaignContext.inbound.conversationId,
		});
	}

	if (!createDraft) {
		await recordCampaignResponderRun(admin, input, {
			idempotencyKey,
			executionId,
			agentVersion,
			output,
			context: campaignContext,
			draftId: null,
			finalizerAction: "skipped_no_draft",
			policyDecisions,
		});
		return {
			action: "skipped_no_draft",
			draftId: null,
			idempotencyKey,
			executionId,
			route: output.route,
			metadata,
			blockedBy: policyDecisions.blockedBy,
		};
	}

	// Resolve handoff_reason for first-class column
	const handoffReason =
		output.handoff.required && output.handoff.reason !== "none"
			? output.handoff.reason
			: null;

	const baseInsertPayload: TablesInsert<"message_drafts"> = {
		workspace_id: input.workspaceId,
		conversation_id: campaignContext.inbound.conversationId,
		source: "ai_agent",
		agent_id: input.agentId ?? null,
		content: output.replyDraft as string,
		status: "pending",
		metadata: metadata as unknown as Json,
	};

	// biome-ignore lint/suspicious/noExplicitAny: new columns pending type regeneration
	const insertResult = await (admin as any)
		.from("message_drafts")
		.insert({
			...baseInsertPayload,
			// First-class columns for DB-level idempotency and observability
			idempotency_key: idempotencyKey,
			inbound_message_id: input.inboundMessageId,
			route: output.route,
			intent: output.intent,
			confidence: output.confidence,
			handoff_reason: handoffReason,
		})
		.select("id")
		.single();

	if (insertResult.error) {
		// Handle DB-level unique constraint violation (concurrent duplicate insert)
		if (isUniqueConstraintViolation(insertResult.error)) {
			// Another concurrent runner already inserted — fetch and return the existing row
			const raceExisting = await findExistingByIdempotencyKey(admin, {
				workspaceId: input.workspaceId,
				idempotencyKey,
			});
			if (raceExisting) {
				return {
					action: "duplicate_skipped",
					draftId: raceExisting.id,
					idempotencyKey,
					executionId,
				};
			}
		}
		throw new Error(
			`campaign responder draft: insert message draft: ${insertResult.error.message}`,
		);
	}

	void scheduleRealtimeFlushForWorkspace(input.workspaceId);
	const draftId = insertResult.data?.id ?? null;
	await recordCampaignResponderRun(admin, input, {
		idempotencyKey,
		executionId,
		agentVersion,
		output,
		context: campaignContext,
		draftId,
		finalizerAction: "created_draft",
		policyDecisions,
	});
	return {
		action: "created_draft",
		draftId,
		idempotencyKey,
		executionId,
		route: output.route,
		metadata,
	};
};

// ── acceptDraftForDispatchInSupabase ─────────────────────────────────────────

const parseAcceptDraftRpcResult = (raw: unknown): ClaimAcceptDraftResult => {
	const row = raw as Record<string, unknown> | null;
	const action = typeof row?.action === "string" ? row.action : null;
	const draftId = typeof row?.draft_id === "string" ? row.draft_id : undefined;
	if (!action) {
		throw new Error("accept draft rpc: missing action");
	}
	if (action === "forbidden") return { action: "not_found" };
	if (action === "not_found") return { action: "not_found" };
	if (action === "not_pending") return { action: "not_pending" };
	if (!draftId) {
		throw new Error(`accept draft rpc: ${action} result missing draft_id`);
	}
	if (action === "send_blocked") {
		return {
			action: "send_blocked",
			draftId,
			reason: typeof row?.reason === "string" ? row.reason : "send_blocked",
		};
	}
	if (action === "accepted") {
		const messageId =
			typeof row?.message_id === "string" ? row.message_id : null;
		const outboxJobId =
			typeof row?.outbox_job_id === "string" ? row.outbox_job_id : null;
		if (!messageId) {
			throw new Error(`accept draft rpc: ${action} result missing message_id`);
		}
		// Slice 4: outcome telemetry. Default to the unmodified 'accepted' shape
		// when older DBs omit the new fields (DB-first deploy compatibility).
		const outcome =
			row?.outcome === "accepted_edited" ? "accepted_edited" : "accepted";
		const edited =
			typeof row?.edited === "boolean"
				? row.edited
				: outcome === "accepted_edited";
		const editDistance =
			typeof row?.edit_distance === "number"
				? row.edit_distance
				: typeof row?.edit_distance === "string"
					? Number(row.edit_distance)
					: undefined;
		const editDistanceRatio =
			typeof row?.edit_distance_ratio === "number"
				? row.edit_distance_ratio
				: typeof row?.edit_distance_ratio === "string"
					? Number(row.edit_distance_ratio)
					: undefined;
		return {
			action,
			draftId,
			messageId,
			outboxJobId: outboxJobId ?? "",
			outcome,
			edited,
			...(editDistance !== undefined && Number.isFinite(editDistance)
				? { editDistance }
				: {}),
			...(editDistanceRatio !== undefined && Number.isFinite(editDistanceRatio)
				? { editDistanceRatio }
				: {}),
		};
	}
	if (action === "already_accepted") {
		const messageId =
			typeof row?.message_id === "string" ? row.message_id : null;
		const outboxJobId =
			typeof row?.outbox_job_id === "string" ? row.outbox_job_id : null;
		if (!messageId) {
			throw new Error(`accept draft rpc: ${action} result missing message_id`);
		}
		return {
			action: "already_accepted",
			draftId,
			messageId,
			outboxJobId: outboxJobId ?? "",
		};
	}
	throw new Error(`accept draft rpc: unsupported action ${action}`);
};

export const acceptDraftForDispatchInSupabase = async (
	admin: SupabaseClient<Database>,
	input: ClaimAcceptDraftInput,
): Promise<ClaimAcceptDraftResult> => {
	// biome-ignore lint/suspicious/noExplicitAny: new RPC pending generated Supabase types refresh
	const result = await (admin as any).rpc("accept_message_draft_for_dispatch", {
		p_workspace_id: input.workspaceId,
		p_conversation_id: input.conversationId,
		p_draft_id: input.draftId,
		p_user_id: input.userId,
		p_author_label: input.authorLabel ?? "Operator",
		// Slice 4: only forward the operator's final body when present so the RPC
		// falls back to the stored draft body (unmodified accept) otherwise.
		...(input.finalContent !== undefined
			? { p_final_content: input.finalContent }
			: {}),
	});
	if (result.error) {
		throw new Error(`accept draft rpc: ${result.error.message}`);
	}
	void scheduleRealtimeFlushForWorkspace(input.workspaceId);
	const accepted = parseAcceptDraftRpcResult(result.data);
	// BORD-1091: the RPC enqueued message.dispatch in its transaction; ring it now.
	if (isOutboxDoorbellEnabled()) {
		await ringAcceptedDraftDispatchDoorbell(result.data, input.workspaceId);
	}
	return accepted;
};

// Backward-compatible export name for existing app route imports.
export const claimAcceptDraftInSupabase = acceptDraftForDispatchInSupabase;

// ── rejectDraftInSupabase ─────────────────────────────────────────────────────
// Reject: writes reviewed_by, rejected_at, rejected_reason on the pending draft.
// Only transitions pending -> rejected; already-rejected drafts return not_found_or_not_pending.

export const rejectDraftInSupabase = async (
	admin: SupabaseClient<Database>,
	input: RejectDraftInput,
): Promise<RejectDraftResult> => {
	const rejectedAt = new Date().toISOString();

	// biome-ignore lint/suspicious/noExplicitAny: new columns pending type regeneration
	const updateResult = await (admin as any)
		.from("message_drafts")
		.update({
			status: "rejected",
			reviewed_by: input.userId,
			rejected_at: rejectedAt,
			rejected_reason: input.reason ?? null,
		})
		.eq("id", input.draftId)
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		.eq("status", "pending")
		.select("id")
		.maybeSingle();

	if (updateResult.error) {
		throw new Error(
			`reject draft: update draft: ${updateResult.error.message}`,
		);
	}

	if (!updateResult.data) {
		return { action: "not_found_or_not_pending" };
	}

	await syncResponderRunFromDraftReviewInSupabase(admin, {
		workspaceId: input.workspaceId,
		draftId: updateResult.data.id as string,
	});

	void scheduleRealtimeFlushForWorkspace(input.workspaceId);
	return { action: "rejected", draftId: updateResult.data.id as string };
};
