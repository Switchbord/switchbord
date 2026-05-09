import { randomUUID } from "node:crypto";
import {
	type createAdminClient,
	OUTBOX_PRIORITY,
	queueOutboxJob,
	readWorkspaceSecret,
} from "@repo/database";
import type { OutboxJob } from "@repo/domain";
import { persistFreeTextOptOutBeforeResponseAi } from "./response-ai-opt-out-policy";

const AI_MODULE = "@repo/ai";

type AdminClient = ReturnType<typeof createAdminClient>;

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

	const resultRecord = result as unknown as Record<string, unknown>;
	const resultText =
		typeof resultRecord.text === "string"
			? resultRecord.text
			: String(resultRecord.text ?? "");
	const handoff = resultRecord.handoff === true;
	const confidence =
		typeof resultRecord.confidence === "number"
			? resultRecord.confidence
			: undefined;
	const handoffKeywords = [
		"[handoff]",
		"[human]",
		"need a human",
		"transferring to a human",
	];
	const textLower = resultText.toLowerCase();
	const heuristicHandoff = handoffKeywords.some((k) => textLower.includes(k));
	const needsHandoff = handoff || heuristicHandoff;

	const optedOut =
		preRunSubscriberStatus === "unsubscribed" ||
		preRunConsentState === "opted_out";
	const withinWindow = conversation.service_window_state === "open";
	const confidenceOk = confidence === undefined || confidence >= 0.5;
	const canAutoSend =
		sendMode === "auto_send" &&
		!needsHandoff &&
		confidenceOk &&
		!optedOut &&
		withinWindow;

	const createdAt = new Date().toISOString();
	let summary: string;
	let auditAction: string;
	let auditEntityId: string | null = null;

	if (needsHandoff) {
		await admin
			.from("conversations")
			.update({ needs_human: true })
			.eq("id", conversationId)
			.eq("workspace_id", conversation.workspace_id);
	}

	if (canAutoSend) {
		const insertResult = await admin
			.from("messages")
			.insert({
				workspace_id: conversation.workspace_id,
				conversation_id: conversationId,
				channel_id: conversation.channel_id,
				contact_id: conversation.contact_id,
				client_message_id: randomUUID(),
				direction: "outbound",
				status: "queued",
				send_mode: "freeform",
				author_label: agentName,
				body: resultText,
				payload: {
					body: resultText,
					sendMode: "freeform",
					agentId: agentConfig.id,
					agentName,
					triggerSource,
					autoReplyMode: payload.mode ?? sendMode,
				} as never,
			})
			.select("id")
			.single();

		if (insertResult.error) {
			throw new Error(
				`agent.run: failed to insert message — ${insertResult.error.message}`,
			);
		}

		await admin
			.from("conversations")
			.update({ last_message_at: createdAt })
			.eq("id", conversationId)
			.eq("workspace_id", conversation.workspace_id);

		await queueOutboxJob({
			workspaceId: job.workspaceId,
			jobType: "message.dispatch",
			priority: OUTBOX_PRIORITY.OPERATOR_DISPATCH,
			dedupeKey: `${conversationId}:${insertResult.data.id}`,
			payload: {
				body: resultText,
				conversationId,
				messageId: insertResult.data.id,
				sendMode: "freeform",
			} as never,
		});

		auditEntityId = insertResult.data.id;
		auditAction = "agent_executed";
		summary = `Agent ${agentName} auto-sent reply for conversation ${conversationId}`;
	} else {
		const draftReason = needsHandoff
			? "handoff"
			: optedOut
				? "opted_out"
				: !withinWindow
					? "service_window_closed"
					: !confidenceOk
						? "low_confidence"
						: "draft_mode";

		// biome-ignore lint/suspicious/noExplicitAny: message_drafts generated types lag first-class responder columns
		const draftInsert = await (admin as any)
			.from("message_drafts")
			.insert({
				workspace_id: conversation.workspace_id,
				conversation_id: conversationId,
				source: "ai_agent",
				agent_id: typeof agentConfig.id === "string" ? agentConfig.id : null,
				content: result.text,
				status: "pending",
				metadata: {
					reason: draftReason,
					triggerSource,
					inboundMessageId: payloadMessageId,
					confidence,
					handoff: needsHandoff,
					originalMode:
						payload.mode ?? (sendMode === "auto_send" ? "auto_send" : "draft"),
				} as never,
			})
			.select("id")
			.single();

		if (draftInsert.error) {
			throw new Error(
				`agent.run: failed to insert draft — ${draftInsert.error.message}`,
			);
		}

		auditEntityId =
			typeof draftInsert.data?.id === "string" ? draftInsert.data.id : null;
		auditAction = "agent_draft_created";
		summary = `Agent ${agentName} proposed draft for conversation ${conversationId} (reason=${draftReason})`;
	}

	await insertResponseAiAuditLog(admin, {
		workspaceId: conversation.workspace_id,
		actorType: "system",
		action: auditAction,
		entityType: canAutoSend ? "message" : "message_draft",
		entityId: auditEntityId ?? conversationId,
		summary,
	});

	return { jobType: job.jobType, summary };
};
