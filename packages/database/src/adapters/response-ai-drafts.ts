import {
	RESPONDER_OUTPUT_V1_VERSION,
	type ResponderOutputV1,
	responderOutputV1Schema,
} from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, TablesInsert } from "../../types";
import { scheduleRealtimeFlushForWorkspace } from "../realtime-relay";
import { recordResponderRunProposalInSupabase } from "./responder-runs";

export const RESPONSE_AI_DRAFT_FINALIZER_VERSION =
	"response_ai_draft_finalizer_v1" as const;
export const DEFAULT_RESPONSE_AI_AGENT_VERSION =
	"response_ai:generic:v1" as const;

export type ResponseAiDraftRunInput = {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly agentId?: string | null;
	readonly agentVersion?: string;
	readonly executionId?: string | null;
	readonly triggerSource?: string | null;
	readonly originalMode?: string | null;
	readonly responderOutput: unknown;
	readonly provider?: string | null;
	readonly model?: string | null;
	readonly configFingerprint?: string | null;
	readonly latencyMs?: number | null;
	readonly inputTokens?: number;
	readonly outputTokens?: number;
	readonly totalTokens?: number;
	readonly costUsdMicros?: number;
};

export type ResponseAiDraftRunResult = {
	readonly action: "created_draft" | "duplicate_skipped" | "skipped_no_draft";
	readonly draftId: string | null;
	readonly idempotencyKey: string;
	readonly route?: ResponderOutputV1["route"];
	readonly blockedBy?: readonly string[];
};

type ExistingDraftRow = { readonly id: string };

const createIdempotencyKey = (input: {
	readonly workspaceId: string;
	readonly conversationId: string;
	readonly inboundMessageId: string;
	readonly agentId?: string | null;
	readonly agentVersion: string;
}) =>
	[
		RESPONSE_AI_DRAFT_FINALIZER_VERSION,
		input.workspaceId,
		input.conversationId,
		input.inboundMessageId,
		input.agentId ?? "agent",
		input.agentVersion,
	].join(":");

const findExistingByIdempotencyKey = async (
	admin: SupabaseClient<Database>,
	input: { readonly workspaceId: string; readonly idempotencyKey: string },
): Promise<ExistingDraftRow | null> => {
	// biome-ignore lint/suspicious/noExplicitAny: message_drafts idempotency columns pending generated types refresh.
	const result = await (admin as any)
		.from("message_drafts")
		.select("id")
		.eq("workspace_id", input.workspaceId)
		.eq("idempotency_key", input.idempotencyKey)
		.maybeSingle();
	if (result.error) {
		throw new Error(
			`response ai draft: read existing draft by idempotency key: ${result.error.message}`,
		);
	}
	return (result.data as ExistingDraftRow | null) ?? null;
};

const isUniqueConstraintViolation = (error: { readonly code?: string }) =>
	error.code === "23505";

const parseResponderOutput = (rawOutput: unknown): ResponderOutputV1 => {
	const parsed = responderOutputV1Schema.safeParse(rawOutput);
	if (!parsed.success) {
		throw new Error(
			`invalid response ai responder output: ${parsed.error.issues
				.map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
				.join("; ")}`,
		);
	}
	return parsed.data;
};

const buildMetadata = (input: {
	readonly idempotencyKey: string;
	readonly inboundMessageId: string;
	readonly executionId: string | null;
	readonly agentVersion: string;
	readonly triggerSource?: string | null;
	readonly originalMode?: string | null;
	readonly output: ResponderOutputV1;
	readonly blockedBy: readonly string[];
}) => ({
	finalizerVersion: RESPONSE_AI_DRAFT_FINALIZER_VERSION,
	responderOutputVersion: RESPONDER_OUTPUT_V1_VERSION,
	idempotencyKey: input.idempotencyKey,
	inboundMessageId: input.inboundMessageId,
	executionId: input.executionId,
	agentVersion: input.agentVersion,
	triggerSource: input.triggerSource ?? null,
	originalMode: input.originalMode ?? null,
	route: input.output.route,
	intent: input.output.intent,
	confidence: input.output.confidence,
	qualification: input.output.qualification,
	handoff: input.output.handoff,
	evidenceRefs: input.output.evidenceRefs,
	responderOutput: input.output,
	policyDecisions: {
		draftOnly: true,
		externalSendQueued: false,
		routeAllowsDraft: input.output.route === "draft_reply",
		replyDraftCreated:
			input.output.route === "draft_reply" &&
			typeof input.output.replyDraft === "string",
		blockedBy: input.blockedBy,
		idempotency: "unique_index",
	},
});

const recordResponseAiRun = async (
	admin: SupabaseClient<Database>,
	input: ResponseAiDraftRunInput,
	args: {
		readonly idempotencyKey: string;
		readonly agentVersion: string;
		readonly output: ResponderOutputV1;
		readonly draftId: string | null;
		readonly finalizerAction:
			| "created_draft"
			| "duplicate_skipped"
			| "skipped_no_draft";
		readonly blockedBy: readonly string[];
	},
) => {
	await recordResponderRunProposalInSupabase(admin, {
		workspaceId: input.workspaceId,
		conversationId: input.conversationId,
		inboundMessageId: input.inboundMessageId,
		idempotencyKey: args.idempotencyKey,
		responderType: "response_ai",
		finalizerVersion: RESPONSE_AI_DRAFT_FINALIZER_VERSION,
		responderOutputVersion: RESPONDER_OUTPUT_V1_VERSION,
		agentId: input.agentId ?? null,
		agentExecutionId: input.executionId ?? null,
		draftId: args.draftId,
		agentVersion: args.agentVersion,
		triggerSource: input.triggerSource ?? null,
		finalizerAction: args.finalizerAction,
		route: args.output.route,
		intent: args.output.intent,
		confidence: args.output.confidence,
		provider: input.provider ?? null,
		model: input.model ?? null,
		configFingerprint: input.configFingerprint ?? null,
		qualification: args.output.qualification,
		attribution: { kind: "generic", inboundMessageId: input.inboundMessageId },
		policyDecisions: {
			draftOnly: true,
			externalSendQueued: false,
			blockedBy: args.blockedBy,
		},
		blockedReasons: args.blockedBy,
		handoffRequired: args.output.handoff.required,
		handoffReason:
			args.output.handoff.reason === "none" ? null : args.output.handoff.reason,
		latencyMs: input.latencyMs ?? null,
		inputTokens: input.inputTokens,
		outputTokens: input.outputTokens,
		totalTokens: input.totalTokens,
		costUsdMicros: input.costUsdMicros,
		metadata: { responderOutput: args.output },
	});
};

export const runResponseAiDraftFinalizerInSupabase = async (
	admin: SupabaseClient<Database>,
	input: ResponseAiDraftRunInput,
): Promise<ResponseAiDraftRunResult> => {
	const agentVersion = input.agentVersion ?? DEFAULT_RESPONSE_AI_AGENT_VERSION;
	const output = parseResponderOutput(input.responderOutput);
	const idempotencyKey = createIdempotencyKey({
		workspaceId: input.workspaceId,
		conversationId: input.conversationId,
		inboundMessageId: input.inboundMessageId,
		agentId: input.agentId ?? null,
		agentVersion,
	});

	const existing = await findExistingByIdempotencyKey(admin, {
		workspaceId: input.workspaceId,
		idempotencyKey,
	});
	if (existing) {
		await recordResponseAiRun(admin, input, {
			idempotencyKey,
			agentVersion,
			output,
			draftId: existing.id,
			finalizerAction: "duplicate_skipped",
			blockedBy: [],
		});
		return {
			action: "duplicate_skipped",
			draftId: existing.id,
			idempotencyKey,
			route: output.route,
		};
	}

	const blockedBy = [
		...(output.route === "draft_reply" ? [] : [`route_${output.route}`]),
		...(output.replyDraft ? [] : ["missing_reply_draft"]),
	];
	const metadata = buildMetadata({
		idempotencyKey,
		inboundMessageId: input.inboundMessageId,
		executionId: input.executionId ?? null,
		agentVersion,
		triggerSource: input.triggerSource,
		originalMode: input.originalMode,
		output,
		blockedBy,
	});

	if (output.route !== "draft_reply" || !output.replyDraft) {
		await recordResponseAiRun(admin, input, {
			idempotencyKey,
			agentVersion,
			output,
			draftId: null,
			finalizerAction: "skipped_no_draft",
			blockedBy,
		});
		return {
			action: "skipped_no_draft",
			draftId: null,
			idempotencyKey,
			route: output.route,
			blockedBy,
		};
	}

	const handoffReason =
		output.handoff.required && output.handoff.reason !== "none"
			? output.handoff.reason
			: null;
	const baseInsertPayload: TablesInsert<"message_drafts"> = {
		workspace_id: input.workspaceId,
		conversation_id: input.conversationId,
		source: "ai_agent",
		agent_id: input.agentId ?? null,
		content: output.replyDraft,
		status: "pending",
		metadata: metadata as unknown as Json,
	};

	// biome-ignore lint/suspicious/noExplicitAny: first-class responder draft columns pending generated types refresh.
	const insertResult = await (admin as any)
		.from("message_drafts")
		.insert({
			...baseInsertPayload,
			idempotency_key: idempotencyKey,
			inbound_message_id: input.inboundMessageId,
			agent_execution_id: input.executionId ?? null,
			route: output.route,
			intent: output.intent,
			confidence: output.confidence,
			handoff_reason: handoffReason,
		})
		.select("id")
		.single();

	if (insertResult.error) {
		if (isUniqueConstraintViolation(insertResult.error)) {
			const raceExisting = await findExistingByIdempotencyKey(admin, {
				workspaceId: input.workspaceId,
				idempotencyKey,
			});
			if (raceExisting) {
				return {
					action: "duplicate_skipped",
					draftId: raceExisting.id,
					idempotencyKey,
					route: output.route,
				};
			}
		}
		throw new Error(
			`response ai draft: insert message draft: ${insertResult.error.message}`,
		);
	}

	void scheduleRealtimeFlushForWorkspace(input.workspaceId);
	const draftId = insertResult.data?.id ?? null;
	await recordResponseAiRun(admin, input, {
		idempotencyKey,
		agentVersion,
		output,
		draftId,
		finalizerAction: "created_draft",
		blockedBy,
	});

	return {
		action: "created_draft",
		draftId,
		idempotencyKey,
		route: output.route,
	};
};
