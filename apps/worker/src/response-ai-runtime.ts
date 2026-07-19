import {
	type createAdminClient,
	readWorkspaceSecret,
	runResponseAiDraftFinalizerInSupabase,
} from "@repo/database";
import { isRobotPausedAt, type OutboxJob } from "@repo/domain";
import { persistFreeTextOptOutBeforeResponseAi } from "./response-ai-opt-out-policy";
import { coerceGenericAgentResultToResponderOutput } from "./response-ai-structured-output";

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
			`reject cancelled response ai draft: ${result.error.message}`,
		);
	}
	return true;
};

const insertResponseAiAuditLog = async (
	admin: AdminClient,
	entry: {
		readonly workspaceId: string;
		readonly actorType: "system" | "operator" | "integration";
		readonly action: string;
		readonly entityType: string;
		readonly entityId: string;
		readonly summary: string;
	},
): Promise<void> => {
	const result = await admin.from("audit_logs").insert({
		workspace_id: entry.workspaceId,
		actor_type: entry.actorType,
		action: entry.action,
		entity_type: entry.entityType,
		entity_id: entry.entityId,
		metadata: { summary: entry.summary } as never,
	});

	if (result.error) {
		throw new Error(`insert response ai audit log: ${result.error.message}`);
	}
};

type ResponseAiAgentJobPayload = {
	readonly agentConfig?: Record<string, unknown> | null;
	readonly agentId?: string | null;
	readonly conversationId?: string | null;
	readonly messageId?: string | null;
	readonly mode?: "auto_send" | "draft" | null;
	readonly triggerSource?: string | null;
};

export const parseResponseAiAgentJobPayload = (
	payload: unknown,
): ResponseAiAgentJobPayload => {
	const record =
		payload && typeof payload === "object" && !Array.isArray(payload)
			? (payload as Record<string, unknown>)
			: {};
	return {
		agentConfig:
			typeof record.agentConfig === "object" && record.agentConfig
				? (record.agentConfig as Record<string, unknown>)
				: null,
		agentId: typeof record.agentId === "string" ? record.agentId : null,
		conversationId:
			typeof record.conversationId === "string" ? record.conversationId : null,
		messageId: typeof record.messageId === "string" ? record.messageId : null,
		mode:
			record.mode === "auto_send" || record.mode === "draft"
				? (record.mode as "auto_send" | "draft")
				: null,
		triggerSource:
			typeof record.triggerSource === "string" ? record.triggerSource : null,
	};
};

export const resolveResponseAiSendMode = (): "auto_send" | "draft_only" =>
	"draft_only";

export const runResponseAiAgentJob = async (input: {
	readonly admin: AdminClient;
	readonly job: OutboxJob;
	readonly payload: ResponseAiAgentJobPayload;
}): Promise<{ readonly jobType: string; readonly summary: string }> => {
	const { admin, job } = input;
	const payload = input.payload;
	const conversationId = payload.conversationId ?? null;
	const payloadAgentId = payload.agentId ?? null;
	const payloadMessageId = payload.messageId ?? null;
	const triggerSource = payload.triggerSource ?? null;

	if (await isOutboxJobCancelled(admin, job)) {
		return {
			jobType: job.jobType,
			summary: `agent.run cancelled before model call for job ${job.id}`,
		};
	}

	if (!conversationId || (!payload.agentConfig && !payloadAgentId)) {
		throw new Error(
			`agent.run job ${job.id} missing agentConfig/agentId or conversationId`,
		);
	}

	if (!payloadMessageId) {
		throw new Error(`agent.run job ${job.id} missing inbound messageId`);
	}

	const convResult = await admin
		.from("conversations")
		.select(
			"id, workspace_id, channel_id, contact_id, service_window_state, service_window_closes_at",
		)
		.eq("id", conversationId)
		.eq("workspace_id", job.workspaceId)
		.maybeSingle();

	if (convResult.error || !convResult.data) {
		throw new Error(
			`agent.run job ${job.id}: conversation ${conversationId} not found in workspace ${job.workspaceId} — ${convResult.error?.message ?? "missing"}`,
		);
	}

	const conversation = convResult.data;

	// Pause Robot: separate lean lookup so generated-types lag on browser
	// robot_paused_until cannot poison the main conversation select type.
	try {
		// biome-ignore lint/suspicious/noExplicitAny: robot_paused_until lags generated types
		const pauseRow = await (admin as any)
			.from("conversations")
			.select("robot_paused_until")
			.eq("id", conversationId)
			.eq("workspace_id", job.workspaceId)
			.maybeSingle();
		const until =
			typeof pauseRow?.data?.robot_paused_until === "string"
				? pauseRow.data.robot_paused_until
				: null;
		if (isRobotPausedAt(until)) {
			return {
				jobType: job.jobType,
				summary: `agent.run skipped: robot paused on conversation ${conversationId} until ${until ?? "unknown"}`,
			};
		}
	} catch (pauseError) {
		// Fail closed for claimed agent.run: do not call the model if we cannot
		// prove the conversation is unpaused.
		console.warn("[response-ai] robot pause check failed; skipping agent.run", {
			workspaceId: job.workspaceId,
			conversationId,
			error:
				pauseError instanceof Error ? pauseError.message : String(pauseError),
		});
		return {
			jobType: job.jobType,
			summary: `agent.run skipped: robot pause check failed for conversation ${conversationId}`,
		};
	}

	let agentConfig: Record<string, unknown> | null = payload.agentConfig ?? null;

	if (!agentConfig && payloadAgentId) {
		const agentRow = await admin
			.from("ai_agents")
			.select(
				"id, name, provider, model, system_prompt, temperature, max_tokens, tools, use_case, is_active",
			)
			.eq("id", payloadAgentId)
			.eq("workspace_id", conversation.workspace_id)
			.maybeSingle();

		if (agentRow.error || !agentRow.data) {
			throw new Error(
				`agent.run job ${job.id}: agent ${payloadAgentId} not found — ${agentRow.error?.message ?? "missing"}`,
			);
		}
		if (agentRow.data.is_active === false) {
			return {
				jobType: job.jobType,
				summary: `agent.run skipped: agent ${payloadAgentId} inactive`,
			};
		}
		agentConfig = {
			id: agentRow.data.id,
			name: agentRow.data.name,
			provider: agentRow.data.provider,
			model: agentRow.data.model,
			systemPrompt: agentRow.data.system_prompt,
			temperature: agentRow.data.temperature,
			maxTokens: agentRow.data.max_tokens,
			tools: agentRow.data.tools,
		};
	}

	if (!agentConfig) {
		throw new Error(`agent.run job ${job.id}: unable to resolve agent config`);
	}

	const inboundResult = await admin
		.from("messages")
		.select("id, workspace_id, conversation_id, direction, body, created_at")
		.eq("id", payloadMessageId)
		.eq("workspace_id", conversation.workspace_id)
		.eq("conversation_id", conversationId)
		.eq("direction", "inbound")
		.maybeSingle();

	if (inboundResult.error || !inboundResult.data) {
		throw new Error(
			`agent.run job ${job.id}: inbound message ${payloadMessageId} not found in conversation ${conversationId} workspace ${conversation.workspace_id}`,
		);
	}

	const contactResult = await admin
		.from("contacts")
		.select("id, subscriber_status, consent_state")
		.eq("id", conversation.contact_id)
		.eq("workspace_id", conversation.workspace_id)
		.maybeSingle();
	if (contactResult.error) {
		throw new Error(
			`agent.run job ${job.id}: failed to load contact consent — ${contactResult.error.message}`,
		);
	}
	const contactRow = contactResult.data;
	const preRunSubscriberStatus = String(contactRow?.subscriber_status ?? "");
	const preRunConsentState = String(contactRow?.consent_state ?? "");
	if (
		preRunSubscriberStatus === "unsubscribed" ||
		preRunConsentState === "opted_out"
	) {
		return {
			jobType: job.jobType,
			summary: `agent.run skipped: contact ${conversation.contact_id ?? "unknown"} opted out`,
		};
	}

	const optOut = await persistFreeTextOptOutBeforeResponseAi({
		admin,
		workspaceId: conversation.workspace_id,
		contactId:
			typeof conversation.contact_id === "string"
				? conversation.contact_id
				: null,
		channelId:
			typeof conversation.channel_id === "string"
				? conversation.channel_id
				: null,
		conversationId,
		inboundMessageId: inboundResult.data.id,
		body:
			typeof inboundResult.data.body === "string"
				? inboundResult.data.body
				: null,
		reason: "agent_run_keyword_opt_out",
	});
	if (optOut.optedOut) {
		return {
			jobType: job.jobType,
			summary: `agent.run skipped: persisted opt-out for inbound ${inboundResult.data.id}`,
		};
	}

	const msgsResult = await admin
		.from("messages")
		.select("id, direction, body, created_at")
		.eq("workspace_id", conversation.workspace_id)
		.eq("conversation_id", conversationId)
		.order("created_at", { ascending: false })
		.limit(20);

	if (msgsResult.error) {
		throw new Error(`Failed to load messages: ${msgsResult.error.message}`);
	}

	const orderedMessages = (msgsResult.data ?? []).reverse();
	const conversationMessages = orderedMessages.map((m) => ({
		id: m.id,
		role: (m.direction === "outbound" || m.direction === "system"
			? "assistant"
			: "user") as "user" | "assistant" | "system",
		content: m.body ?? "",
		createdAt: m.created_at,
	}));

	const agentName =
		typeof agentConfig.name === "string" ? agentConfig.name : "Margaret";
	const provider =
		agentConfig.provider === "openai" ||
		agentConfig.provider === "anthropic" ||
		agentConfig.provider === "openrouter"
			? agentConfig.provider
			: ("openrouter" as const);
	const model =
		typeof agentConfig.model === "string"
			? agentConfig.model
			: "openrouter/anthropic/claude-sonnet-4";
	const systemPrompt =
		typeof agentConfig.systemPrompt === "string"
			? agentConfig.systemPrompt
			: "";
	const temperature =
		typeof agentConfig.temperature === "number" ? agentConfig.temperature : 0.7;
	const maxTokens =
		typeof agentConfig.maxTokens === "number" ? agentConfig.maxTokens : 1024;
	const sendMode = resolveResponseAiSendMode();

	const secretKind =
		provider === "openai"
			? "openai-api-key"
			: provider === "anthropic"
				? "anthropic-api-key"
				: "openrouter-api-key";

	const apiKey = await readWorkspaceSecret({
		workspaceId: conversation.workspace_id,
		kind: secretKind,
		fallbackValue:
			process.env[
				secretKind.toUpperCase().replaceAll("-", "_") as keyof NodeJS.ProcessEnv
			],
	});

	if (!apiKey) {
		throw new Error(
			`agent.run job ${job.id}: no API key found for provider ${provider}`,
		);
	}

	const agentIdStr = (
		typeof agentConfig.id === "string" ? agentConfig.id : job.id
	) as string;

	const { executeAgent, recordLlmUsage } = (await import(AI_MODULE)) as {
		readonly executeAgent: (
			input: Record<string, unknown>,
		) => Promise<Record<string, unknown>>;
		readonly recordLlmUsage: (
			ctx: Record<string, unknown>,
			metrics: Record<string, unknown>,
			outcome: string,
		) => Promise<void>;
	};

	const capturedExecutionId: string | null = null;
	const result = await executeAgent({
		agent: {
			id: agentIdStr,
			name: agentName,
			provider,
			model,
			systemPrompt,
			temperature,
			maxTokens,
			tools: Array.isArray(agentConfig.tools)
				? (agentConfig.tools as never[])
				: [],
			mcpServers: [],
			useCase: "customer_response",
			isActive: true,
			sendMode,
		},
		workspaceId: conversation.workspace_id,
		conversationId,
		messages: conversationMessages,
		apiKey,
		tracking: {
			onStart: async (executionId: string) => {
				try {
					// biome-ignore lint/suspicious/noExplicitAny: ai_agent_executions pending generated types refresh
					await (admin as any).from("ai_agent_executions").insert({
						id: executionId,
						workspace_id: conversation.workspace_id,
						agent_id: agentIdStr,
						conversation_id: conversationId,
						trigger_type: "inbound_message",
						status: "running",
					});
				} catch {
					// Non-critical — tracking insert failure should not block execution.
				}
			},
			onComplete: async (
				executionId: string,
				agentResult: Record<string, unknown>,
			) => {
				try {
					// biome-ignore lint/suspicious/noExplicitAny: ai_agent_executions pending generated types refresh
					await (admin as any)
						.from("ai_agent_executions")
						.update({
							status: "completed",
							input_tokens: (agentResult.usage as Record<string, number>)
								.promptTokens,
							output_tokens: (agentResult.usage as Record<string, number>)
								.completionTokens,
							tool_calls: (
								(agentResult.toolCalls as Record<string, unknown>[]) ?? []
							).map((tc: Record<string, unknown>) => ({
								name: String(tc.name ?? "unknown"),
								args: tc.args ?? null,
								result: tc.result ?? null,
								duration_ms:
									typeof tc.durationMs === "number" ? tc.durationMs : 0,
							})),
							result: String(agentResult.text ?? ""),
							duration_ms:
								typeof agentResult.durationMs === "number"
									? agentResult.durationMs
									: 0,
						} as never)
						.eq("id", executionId);
				} catch {
					// Non-critical.
				}

				try {
					const modelRef =
						typeof model === "string" && typeof provider === "string"
							? `${provider}/${model}`
							: String(model ?? "unknown");
					await recordLlmUsage(
						{
							workspaceId: conversation.workspace_id,
							source: "agent_customer",
							agentId: agentIdStr,
							conversationId,
							provider: String(provider ?? "unknown"),
							model: modelRef,
							requestId: executionId,
						},
						{
							inputTokens: (agentResult.usage as Record<string, number>)
								.promptTokens,
							outputTokens: (agentResult.usage as Record<string, number>)
								.completionTokens,
							totalTokens: (agentResult.usage as Record<string, number>)
								.totalTokens,
							durationMs:
								typeof agentResult.durationMs === "number"
									? agentResult.durationMs
									: 0,
						},
						"success",
					);
				} catch {
					// Fail-open: telemetry errors must never block the agent pipeline.
				}
			},
			onFailure: async (
				executionId: string,
				error: string,
				durationMs: number,
			) => {
				try {
					// biome-ignore lint/suspicious/noExplicitAny: ai_agent_executions pending generated types refresh
					await (admin as any)
						.from("ai_agent_executions")
						.update({ status: "failed", error, duration_ms: durationMs })
						.eq("id", executionId);
				} catch {
					// Non-critical.
				}
			},
		},
	});

	if (await isOutboxJobCancelled(admin, job)) {
		return {
			jobType: job.jobType,
			summary: `agent.run cancelled after model execution for job ${job.id}`,
		};
	}

	const resultRecord = result as unknown as Record<string, unknown>;
	const responderOutput = coerceGenericAgentResultToResponderOutput({
		result: resultRecord,
		conversationId,
		inboundMessageId: payloadMessageId,
	});
	const needsHandoff = responderOutput.handoff.required;
	if (needsHandoff) {
		await admin
			.from("conversations")
			.update({ needs_human: true })
			.eq("id", conversationId)
			.eq("workspace_id", conversation.workspace_id);
	}
	const usage = resultRecord.usage as Record<string, number> | undefined;
	const finalizerResult = await runResponseAiDraftFinalizerInSupabase(admin, {
		workspaceId: conversation.workspace_id,
		conversationId,
		inboundMessageId: payloadMessageId,
		agentId: typeof agentConfig.id === "string" ? agentConfig.id : null,
		agentVersion:
			typeof agentConfig.version === "string" ? agentConfig.version : undefined,
		executionId: capturedExecutionId,
		triggerSource,
		originalMode:
			payload.mode ?? (sendMode === "auto_send" ? "auto_send" : "draft"),
		provider: typeof provider === "string" ? provider : null,
		model: typeof model === "string" ? `${provider}/${model}` : null,
		configFingerprint: `${provider}:${model}:${temperature}:${maxTokens}`,
		latencyMs:
			typeof resultRecord.durationMs === "number"
				? resultRecord.durationMs
				: null,
		inputTokens: usage?.promptTokens,
		outputTokens: usage?.completionTokens,
		totalTokens: usage?.totalTokens,
		responderOutput,
	});
	if (await rejectDraftIfJobCancelled(admin, job, finalizerResult.draftId)) {
		return {
			jobType: job.jobType,
			summary: `agent.run cancelled after draft finalization for job ${job.id}`,
		};
	}
	const auditEntityId = finalizerResult.draftId ?? conversationId;
	const auditAction =
		finalizerResult.action === "created_draft"
			? "agent_draft_created"
			: finalizerResult.action === "duplicate_skipped"
				? "agent_draft_duplicate"
				: "agent_no_draft";
	const summary =
		finalizerResult.action === "created_draft"
			? `Agent ${agentName} proposed draft for conversation ${conversationId} (reason=route_${finalizerResult.route ?? "unknown"})`
			: finalizerResult.action === "duplicate_skipped"
				? `Agent ${agentName} skipped duplicate draft for conversation ${conversationId}`
				: `Agent ${agentName} produced no draft for conversation ${conversationId} (reason=${finalizerResult.blockedBy?.[0] ?? "no_draft"})`;

	await insertResponseAiAuditLog(admin, {
		workspaceId: conversation.workspace_id,
		actorType: "system",
		action: auditAction,
		entityType: "message_draft",
		entityId: auditEntityId ?? conversationId,
		summary,
	});

	return { jobType: job.jobType, summary };
};
