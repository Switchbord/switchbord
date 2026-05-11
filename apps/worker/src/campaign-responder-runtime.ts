import {
	type createAdminClient,
	readWorkspaceSecret,
	runCampaignResponderDraftInSupabase,
} from "@repo/database";
import {
	classifyFuturaReply,
	type FuturaClassifierResult,
	type OutboxJob,
} from "@repo/domain";
import { persistFreeTextOptOutBeforeResponseAi } from "./response-ai-opt-out-policy";

const AI_MODULE = "@repo/ai";

type AdminClient = ReturnType<typeof createAdminClient>;

const isOutboxJobCancelled = async (
	admin: AdminClient,
	job: OutboxJob,
): Promise<boolean> => {
	const result = await admin
		.from("outbox_jobs")
		.select("id, status")
		.eq("id", job.id)
		.eq("workspace_id", job.workspaceId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`read outbox cancellation state: ${result.error.message}`);
	}
	return result.data?.status === "cancelled";
};

const rejectDraftIfJobCancelled = async (
	admin: AdminClient,
	job: OutboxJob,
	draftId: string | null | undefined,
): Promise<boolean> => {
	if (!draftId || !(await isOutboxJobCancelled(admin, job))) return false;
	const result = await admin
		.from("message_drafts")
		.update({ status: "rejected" })
		.eq("id", draftId)
		.eq("workspace_id", job.workspaceId)
		.eq("status", "pending");
	if (result.error) {
		throw new Error(
			`reject cancelled campaign responder draft: ${result.error.message}`,
		);
	}
	return true;
};

type CampaignResponderDraftJobPayload = {
	readonly inboundMessageId?: string | null;
	readonly campaignId?: string | null;
	readonly campaignRecipientId?: string | null;
	readonly agentId?: string | null;
	readonly agentVersion?: string | null;
	readonly modelProvider?: "anthropic" | "openai" | "openrouter" | null;
	readonly modelId?: string | null;
	readonly enabled?: boolean;
};

export const parseCampaignResponderDraftJobPayload = (
	payload: unknown,
): CampaignResponderDraftJobPayload => {
	const record =
		payload && typeof payload === "object" && !Array.isArray(payload)
			? (payload as Record<string, unknown>)
			: {};
	const modelProvider =
		record.modelProvider === "anthropic" ||
		record.modelProvider === "openai" ||
		record.modelProvider === "openrouter"
			? record.modelProvider
			: null;
	return {
		inboundMessageId:
			typeof record.inboundMessageId === "string"
				? record.inboundMessageId
				: null,
		campaignId:
			typeof record.campaignId === "string" ? record.campaignId : null,
		campaignRecipientId:
			typeof record.campaignRecipientId === "string"
				? record.campaignRecipientId
				: null,
		agentId: typeof record.agentId === "string" ? record.agentId : null,
		agentVersion:
			typeof record.agentVersion === "string" ? record.agentVersion : null,
		modelProvider,
		modelId: typeof record.modelId === "string" ? record.modelId : null,
		enabled: record.enabled === true,
	};
};

const secretKindForProvider = (
	provider: "anthropic" | "openai" | "openrouter",
): "anthropic-api-key" | "openai-api-key" | "openrouter-api-key" => {
	if (provider === "openai") return "openai-api-key";
	if (provider === "openrouter") return "openrouter-api-key";
	return "anthropic-api-key";
};

export const runCampaignResponderDraftJob = async (input: {
	readonly admin: AdminClient;
	readonly job: OutboxJob;
	readonly payload: CampaignResponderDraftJobPayload;
}): Promise<{ readonly jobType: string; readonly summary: string }> => {
	const { admin, job, payload } = input;

	if (await isOutboxJobCancelled(admin, job)) {
		return {
			jobType: job.jobType,
			summary: `campaign.responder.draft cancelled before model call for job ${job.id}`,
		};
	}

	if (payload.enabled !== true) {
		return {
			jobType: job.jobType,
			summary: `campaign.responder.draft disabled for job ${job.id}`,
		};
	}

	if (!payload.inboundMessageId) {
		throw new Error(
			`campaign.responder.draft job ${job.id} missing inboundMessageId`,
		);
	}
	if (!payload.campaignId || !payload.campaignRecipientId) {
		throw new Error(
			`campaign.responder.draft job ${job.id} missing campaign attribution`,
		);
	}

	const modelProvider = payload.modelProvider ?? "anthropic";
	const modelId = payload.modelId ?? "claude-3-5-haiku-20241022";

	const result = await runCampaignResponderDraftInSupabase(admin, {
		workspaceId: job.workspaceId,
		inboundMessageId: payload.inboundMessageId,
		agentId: payload.agentId ?? null,
		agentVersion: payload.agentVersion ?? undefined,
		executionId: job.id,
		provider: modelProvider,
		model: modelId,
		configFingerprint: `${modelProvider}:${modelId}:${payload.agentVersion ?? "default"}`,
		executeResponder: async (executorInput) => {
			const campaignContext = executorInput.campaignContext;
			const contextRecord = campaignContext as {
				readonly campaign?: { readonly id?: string } | null;
				readonly campaignRecipient?: { readonly id?: string } | null;
				readonly inbound?: {
					readonly id?: string;
					readonly providerMessageId?: string | null;
					readonly body?: string;
					readonly buttonId?: string | null;
					readonly channelId?: string | null;
					readonly conversationId?: string;
					readonly contactId?: string;
				};
				readonly contact?: { readonly subscriberStatus?: string | null } | null;
			};
			if (
				payload.campaignId &&
				contextRecord.campaign?.id !== payload.campaignId
			) {
				throw new Error(
					`campaign.responder.draft job ${job.id}: campaign mismatch`,
				);
			}
			if (
				payload.campaignRecipientId &&
				contextRecord.campaignRecipient?.id !== payload.campaignRecipientId
			) {
				throw new Error(
					`campaign.responder.draft job ${job.id}: campaign recipient mismatch`,
				);
			}
			const inboundText = contextRecord.inbound?.body ?? "";
			const classifierResult = classifyFuturaReply({
				replyText: inboundText,
				buttonPayload: contextRecord.inbound?.buttonId ?? null,
				isOptedOut: contextRecord.contact?.subscriberStatus === "unsubscribed",
			});
			const classifierDetectedFreeTextOptOut =
				classifierResult.resolved === true &&
				classifierResult.route === "opt_out" &&
				classifierResult.intent !== "already_opted_out" &&
				classifierResult.intent !== "opt_out_button";
			const optOut = await persistFreeTextOptOutBeforeResponseAi({
				admin,
				workspaceId: job.workspaceId,
				contactId: contextRecord.inbound?.contactId ?? null,
				channelId: contextRecord.inbound?.channelId ?? null,
				conversationId: contextRecord.inbound?.conversationId ?? null,
				inboundMessageId: contextRecord.inbound?.id ?? payload.inboundMessageId,
				providerMessageId: contextRecord.inbound?.providerMessageId ?? null,
				body: inboundText,
				reason: "futura_classifier_opt_out",
				detectedOptOut: classifierDetectedFreeTextOptOut,
			});
			if (optOut.optedOut || classifierResult.route === "opt_out") {
				return {
					version: "responder_output_v1",
					route: "opt_out",
					intent: classifierResult.intent ?? "free_text_opt_out_persisted",
					confidence: classifierResult.confidence ?? 1,
					qualification: classifierResult.qualification ?? {
						status: "unqualified",
						interestLevel: "none",
						bookingStatus: "unknown",
						requestedFollowUp: false,
						reasons: [
							optOut.optedOut ? "opt_out_persisted" : "opt_out_classified",
						],
					},
					handoff: { required: true, reason: "opt_out" },
					evidenceRefs: [{ type: "message", id: payload.inboundMessageId }],
				};
			}

			const apiKey = await readWorkspaceSecret({
				workspaceId: job.workspaceId,
				kind: secretKindForProvider(modelProvider),
				fallbackValue:
					process.env[
						secretKindForProvider(modelProvider)
							.toUpperCase()
							.replaceAll("-", "_") as keyof NodeJS.ProcessEnv
					],
			});

			if (!apiKey) {
				throw new Error(
					`campaign.responder.draft job ${job.id}: no API key found for provider ${modelProvider}`,
				);
			}

			const { runFuturaResponderExecutor } = (await import(AI_MODULE)) as {
				readonly runFuturaResponderExecutor: (input: {
					readonly campaignContext: unknown;
					readonly classifierResult: FuturaClassifierResult;
					readonly inboundText: string;
					readonly inboundMessageId: string;
					readonly model: {
						readonly provider: typeof modelProvider;
						readonly modelId: string;
						readonly apiKey: string;
					};
				}) => Promise<unknown>;
			};

			const output = await runFuturaResponderExecutor({
				campaignContext,
				classifierResult,
				inboundText,
				inboundMessageId: payload.inboundMessageId as string,
				model: { provider: modelProvider, modelId, apiKey },
			});
			if (await isOutboxJobCancelled(admin, job)) {
				throw new Error(
					`campaign.responder.draft job ${job.id} cancelled after model execution`,
				);
			}
			return output;
		},
	});

	if (await rejectDraftIfJobCancelled(admin, job, result.draftId)) {
		return {
			jobType: job.jobType,
			summary: `campaign.responder.draft cancelled after draft finalization for job ${job.id}`,
		};
	}

	return {
		jobType: job.jobType,
		summary: `campaign.responder.draft ${result.action} inbound=${payload.inboundMessageId} draft=${result.draftId ?? "none"}`,
	};
};
