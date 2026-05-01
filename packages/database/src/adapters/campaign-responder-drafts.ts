import { randomUUID } from "node:crypto";
import {
	RESPONDER_OUTPUT_V1_VERSION,
	type ResponderOutputV1,
	responderOutputV1Schema,
} from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, TablesInsert } from "../../types";
import {
	type CampaignResponderContextResult,
	resolveCampaignResponderContextInSupabase,
} from "./campaign-responder-context";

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
	readonly idempotency: "read_before_insert";
	readonly idempotencyLimitation: string;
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

type ExistingDraftRow = {
	readonly id: string;
	readonly metadata: Json | null;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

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

const metadataHasIdempotencyKey = (
	metadata: Json | null,
	idempotencyKey: string,
): boolean => {
	const record = asRecord(metadata);
	return record?.idempotencyKey === idempotencyKey;
};

const findExistingCampaignResponderDraft = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		readonly idempotencyKey: string;
	},
): Promise<ExistingDraftRow | null> => {
	// Read-before-insert idempotency because the current schema has no stable
	// unique constraint over message_drafts metadata. This is deterministic for
	// serial/retried jobs, but a DB constraint should be added before concurrent
	// campaign responder fan-out is enabled globally.
	const pageSize = 200;
	let offset = 0;
	while (true) {
		const result = await admin
			.from("message_drafts")
			.select("id, metadata")
			.eq("workspace_id", input.workspaceId)
			.eq("conversation_id", input.conversationId)
			.eq("source", "ai_agent")
			.order("proposed_at", { ascending: false })
			.range(offset, offset + pageSize - 1);

		if (result.error) {
			throw new Error(
				`campaign responder draft: read existing drafts: ${result.error.message}`,
			);
		}

		const rows = (result.data ?? []) as ExistingDraftRow[];
		const existing = rows.find((row) =>
			metadataHasIdempotencyKey(row.metadata, input.idempotencyKey),
		);
		if (existing) return existing;
		if (rows.length < pageSize) return null;
		offset += pageSize;
	}
};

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
		idempotency: "read_before_insert",
		idempotencyLimitation:
			"message_drafts currently has no unique constraint for campaign responder idempotency; this helper performs a workspace/conversation scoped read-before-insert.",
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

	const existing = await findExistingCampaignResponderDraft(admin, {
		workspaceId: input.workspaceId,
		conversationId: campaignContext.inbound.conversationId,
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

	const insertPayload: TablesInsert<"message_drafts"> = {
		workspace_id: input.workspaceId,
		conversation_id: campaignContext.inbound.conversationId,
		source: "ai_agent",
		agent_id: input.agentId ?? null,
		content: output.replyDraft as string,
		status: "pending",
		metadata: metadata as unknown as Json,
	};

	const insertResult = await admin
		.from("message_drafts")
		.insert(insertPayload)
		.select("id")
		.single();

	if (insertResult.error) {
		throw new Error(
			`campaign responder draft: insert message draft: ${insertResult.error.message}`,
		);
	}

	const draftId = insertResult.data?.id ?? null;
	return {
		action: "created_draft",
		draftId,
		idempotencyKey,
		executionId,
		route: output.route,
		metadata,
	};
};
