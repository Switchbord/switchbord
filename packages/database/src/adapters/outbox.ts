import { randomUUID } from "node:crypto";
import type { OutboxJob } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, TablesInsert, TablesUpdate } from "../../types";
import { OUTBOX_PRIORITY } from "../outbox-priorities";
import { readWorkspaceSecret } from "../vault-store";

// Dynamic import path for @repo/ai — avoids circular dep at typecheck time.
const _AI_MODULE = "@repo/ai";

const RESPONSE_AI_AUTO_SEND_EXPERIMENT_ENV =
	"RESPONSE_AI_AUTO_SEND_EXPERIMENT_ENABLED";

export const isResponseAiAutoSendExperimentEnabled = (): boolean =>
	process.env[RESPONSE_AI_AUTO_SEND_EXPERIMENT_ENV] === "true";

export const resolveResponseAiSendMode = (
	payloadMode: "auto_send" | "draft" | null,
	agentSendMode: unknown,
): "auto_send" | "draft_only" => {
	const requestedAutoSend =
		payloadMode === "auto_send" ||
		(payloadMode === null && agentSendMode === "auto_send");

	if (!requestedAutoSend) {
		return "draft_only";
	}

	return isResponseAiAutoSendExperimentEnabled() ? "auto_send" : "draft_only";
};

import { transcribeAudioMessage } from "./audio-transcription";
import { dispatchCampaignInSupabase } from "./campaigns";
import { processContactImportJob } from "./contact-imports";
import { resumeJourneyRun, startJourneyRun } from "./journey-engine";
import {
	dispatchMessageViaMetaInSupabase,
	insertAuditLog,
	queueOutboxJobInSupabase,
} from "./messages";
import { extractPayloadRecord, mapOutboxRow, nowIso } from "./shared";
import { syncTemplatesFromMetaInSupabase } from "./templates";
import { processStoredWebhookEventInSupabase } from "./webhook";
import { resolveWorkspaceContext } from "./workspaces";

export { mapOutboxRow } from "./shared";

export type OutboxBacklogNextDuePending = {
	readonly jobId: string;
	readonly workspaceId: string;
	readonly jobType: string;
	readonly status: string;
	readonly priority: number;
	readonly createdAt: string;
	readonly scheduledAt: string;
	readonly attemptCount: number;
	readonly maxAttempts: number;
};

export type OutboxBacklogSnapshot = {
	readonly observedAt: string;
	readonly pendingCount: number;
	readonly nextDuePending: OutboxBacklogNextDuePending | null;
};

const OUTBOX_BACKLOG_SNAPSHOT_COLUMNS =
	"id, workspace_id, job_type, status, priority, created_at, scheduled_at, attempt_count, max_attempts";

type OutboxBacklogSnapshotOptions = {
	readonly workspaceId?: string;
	readonly nowIso?: string;
};

// ─── OUTBOX domain ───

export const getOutboxBacklogSnapshotFromSupabase = async (
	admin: SupabaseClient<Database>,
	options: OutboxBacklogSnapshotOptions = {},
): Promise<OutboxBacklogSnapshot> => {
	const observedAt = options.nowIso ?? nowIso();
	let query = admin
		.from("outbox_jobs")
		.select(OUTBOX_BACKLOG_SNAPSHOT_COLUMNS, { count: "exact" })
		.eq("status", "pending")
		.lte("scheduled_at", observedAt);

	if (options.workspaceId) {
		query = query.eq("workspace_id", options.workspaceId);
	}

	const result = await query
		.order("priority", { ascending: true })
		.order("scheduled_at", { ascending: true })
		.limit(1);

	if (result.error) {
		throw new Error(`read outbox backlog snapshot: ${result.error.message}`);
	}

	const nextDuePending = (result.data?.[0] ?? null) as {
		readonly attempt_count: number;
		readonly created_at: string;
		readonly id: string;
		readonly job_type: string;
		readonly max_attempts: number;
		readonly priority: number;
		readonly scheduled_at: string;
		readonly status: string;
		readonly workspace_id: string;
	} | null;

	return {
		observedAt,
		pendingCount: result.count ?? 0,
		nextDuePending: nextDuePending
			? {
					attemptCount: nextDuePending.attempt_count,
					createdAt: nextDuePending.created_at,
					jobId: nextDuePending.id,
					jobType: nextDuePending.job_type,
					maxAttempts: nextDuePending.max_attempts,
					priority: nextDuePending.priority,
					scheduledAt: nextDuePending.scheduled_at,
					status: nextDuePending.status,
					workspaceId: nextDuePending.workspace_id,
				}
			: null,
	};
};

export const claimNextOutboxJobFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId?: string,
): Promise<OutboxJob | null> => {
	// When workspaceId is provided, validate it exists; otherwise the worker
	// claims jobs across all workspaces (DB function supports NULL param).
	if (workspaceId) {
		await resolveWorkspaceContext(admin, { workspaceId });
	}

	// Use the atomic claim_next_outbox_job DB function which uses
	// SELECT FOR UPDATE SKIP LOCKED to prevent double-processing under
	// concurrent workers - no retry loop required.
	const result = await admin.rpc("claim_next_outbox_job", {
		p_workspace_id: workspaceId ?? undefined,
	});

	if (result.error) {
		throw new Error(`claim next outbox job: ${result.error.message}`);
	}

	const rows = result.data as unknown[];
	if (!rows || rows.length === 0) {
		return null;
	}

	return mapOutboxRow(rows[0] as Parameters<typeof mapOutboxRow>[0]);
};

export const completeOutboxJobInSupabase = async (
	admin: SupabaseClient<Database>,
	jobId: string,
): Promise<OutboxJob | null> => {
	const result = await admin
		.from("outbox_jobs")
		.update({
			status: "completed",
			finished_at: nowIso(),
			last_error: null,
		})
		.eq("id", jobId)
		.select("*")
		.maybeSingle();

	if (result.error) {
		throw new Error(`complete outbox job: ${result.error.message}`);
	}

	return result.data ? mapOutboxRow(result.data) : null;
};

export const failOutboxJobInSupabase = async (
	admin: SupabaseClient<Database>,
	jobId: string,
	errorMessage: string,
	scheduledAt?: string,
): Promise<OutboxJob | null> => {
	const updatePayload: TablesUpdate<"outbox_jobs"> = {
		status: "failed",
		finished_at: nowIso(),
		last_error: errorMessage,
	};
	if (scheduledAt) {
		// Schedule a retry: reset to pending with the specified scheduled_at time
		updatePayload.status = "pending";
		updatePayload.finished_at = null;
		updatePayload.scheduled_at = scheduledAt;
	}
	const result = await admin
		.from("outbox_jobs")
		.update(updatePayload)
		.eq("id", jobId)
		.select("*")
		.maybeSingle();

	if (result.error) {
		throw new Error(`fail outbox job: ${result.error.message}`);
	}

	return result.data ? mapOutboxRow(result.data) : null;
};

export const rateLimitOutboxJobInSupabase = async (
	admin: SupabaseClient<Database>,
	jobId: string,
	retryAfterIso: string,
): Promise<OutboxJob | null> => {
	// Step 1: read the current attempts value
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const readResult = await (admin as any)
		.from("outbox_jobs")
		.select("attempts")
		.eq("id", jobId)
		.maybeSingle();

	const currentAttempts: number =
		typeof readResult.data?.attempts === "number"
			? readResult.data.attempts
			: 0;

	// Step 2: write rate_limited status + incremented attempts
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const updateResult = await (admin as any)
		.from("outbox_jobs")
		.update({
			status: "rate_limited",
			retry_after: retryAfterIso,
			attempts: currentAttempts + 1,
		})
		.eq("id", jobId)
		.select("*")
		.maybeSingle();

	if (updateResult.error) {
		throw new Error(`rate limit outbox job: ${updateResult.error.message}`);
	}

	return updateResult.data ? mapOutboxRow(updateResult.data) : null;
};

export const executeOutboxJobInSupabase = async (
	admin: SupabaseClient<Database>,
	jobId: string,
): Promise<{
	readonly jobType: string;
	readonly summary: string;
}> => {
	const jobResult = await admin
		.from("outbox_jobs")
		.select("*")
		.eq("id", jobId)
		.maybeSingle();

	if (jobResult.error) {
		throw new Error(`load outbox job ${jobId}: ${jobResult.error.message}`);
	}

	const job = jobResult.data;
	if (!job) {
		throw new Error(`outbox job ${jobId} not found`);
	}

	const payload = extractPayloadRecord(job.payload);

	if (job.job_type === "process_webhook_event") {
		const webhookEventId =
			typeof payload?.webhookEventId === "string"
				? payload.webhookEventId
				: null;

		if (!webhookEventId) {
			throw new Error(`outbox job ${jobId} is missing webhookEventId`);
		}

		const result = await processStoredWebhookEventInSupabase(
			admin,
			webhookEventId,
		);

		return {
			jobType: job.job_type,
			summary: `processed ${result.processedMessages} messages, ${result.processedStatuses} statuses, and ${result.processedAccountAlerts} account alerts`,
		};
	}

	if (job.job_type === "webhook.replay") {
		const webhookDeliveryId =
			typeof payload?.webhookDeliveryId === "string"
				? payload.webhookDeliveryId
				: null;

		if (!webhookDeliveryId) {
			throw new Error(`outbox job ${jobId} is missing webhookDeliveryId`);
		}

		const result = await processStoredWebhookEventInSupabase(
			admin,
			webhookDeliveryId,
		);

		return {
			jobType: job.job_type,
			summary: `replayed ${result.processedMessages} messages, ${result.processedStatuses} statuses, and ${result.processedAccountAlerts} account alerts`,
		};
	}

	if (job.job_type === "message.dispatch") {
		const result = await dispatchMessageViaMetaInSupabase(admin, job);
		if (!result) {
			return { jobType: job.job_type, summary: "dispatch failed" };
		}
		return {
			jobType: job.job_type,
			summary: `dispatched message ${result.message.id} as ${result.providerMessageId} (${result.providerStatus})`,
		};
	}

	if (
		job.job_type === "journey_trigger" ||
		job.job_type === "journey.trigger.legacy"
	) {
		const contactId =
			typeof payload?.contactId === "string" ? payload.contactId : null;
		const journeyId =
			typeof payload?.journeyId === "string" ? payload.journeyId : null;
		const channelId =
			typeof payload?.channelId === "string"
				? payload.channelId
				: job.channel_id;
		const triggerContext =
			payload?.triggerContext != null &&
			typeof payload.triggerContext === "object" &&
			!Array.isArray(payload.triggerContext)
				? (payload.triggerContext as Record<string, unknown>)
				: {};

		if (!contactId || !journeyId) {
			console.warn(
				`[executeOutboxJob] journey trigger missing required fields: job=${jobId} contactId=${contactId} journeyId=${journeyId}`,
			);
			return {
				jobType: job.job_type,
				summary: `missing contactId or journeyId in journey trigger job ${jobId}`,
			};
		}

		const result = await startJourneyRun(admin, {
			workspaceId: job.workspace_id,
			journeyId,
			contactId,
			channelId: channelId ?? "",
			triggerContext,
		});
		return {
			jobType: job.job_type,
			summary: `journey run ${result.runId}: ${result.status}`,
		};
	}

	if (job.job_type === "journey.resume") {
		const {
			journeyRunWaitId,
			buttonId,
			text,
			replyType,
			flowToken,
			flowResponse,
			messageId,
			campaignId,
			campaignRecipientId,
			wait,
		} = payload as {
			journeyRunWaitId: string;
			buttonId?: string | null;
			text?: string | null;
			replyType?: "button" | "text" | "flow" | "any" | null;
			flowToken?: string | null;
			flowResponse?: Record<string, unknown> | null;
			messageId: string;
			campaignId?: string | null;
			campaignRecipientId?: string | null;
			wait?: Parameters<typeof resumeJourneyRun>[1]["wait"];
		};

		if (!journeyRunWaitId) {
			return {
				jobType: job.job_type,
				summary: "missing journeyRunWaitId",
			};
		}

		const result = await resumeJourneyRun(admin, {
			journeyRunWaitId,
			workspaceId: job.workspace_id,
			wait,
			inboundPayload: {
				buttonId,
				text,
				replyType,
				flowToken,
				flowResponse,
				messageId,
				campaignId,
				campaignRecipientId,
			},
		});
		return {
			jobType: job.job_type,
			summary: `journey resumed: ${result.status}`,
		};
	}

	if (job.job_type === "emarsys.event.process") {
		const eventType =
			typeof payload?.eventType === "string" ? payload.eventType : "unknown";
		const contactId =
			typeof payload?.contactId === "string" ? payload.contactId : null;
		const externalId =
			typeof payload?.externalId === "string" ? payload.externalId : null;
		console.info(
			`[executeOutboxJob] emarsys event process: job=${jobId} eventType=${eventType} contactId=${contactId}`,
		);
		// Log the full emarsys payload to audit_logs for traceability
		// Use job.workspace_id directly instead of resolveWorkspaceContext
		const workspaceId = job.workspace_id;
		const auditInsert: TablesInsert<"audit_logs"> = {
			workspace_id: workspaceId,
			actor_type: "integration",
			action: "emarsys.event.process",
			entity_type: "outbox_job",
			entity_id: jobId,
			before_state: null,
			after_state: job.payload ?? null,
			metadata: {
				summary: `Emarsys event processed for job ${jobId}. eventType=${eventType}${contactId ? ` contactId=${contactId}` : ""}${externalId ? ` externalId=${externalId}` : ""}`,
			},
		};
		const auditResult = await admin.from("audit_logs").insert(auditInsert);
		if (auditResult.error) {
			console.warn(
				`[executeOutboxJob] failed to insert audit log for emarsys event job ${jobId}: ${auditResult.error.message}`,
			);
		}
		return {
			jobType: job.job_type,
			summary: `emarsys event processed for job ${jobId} eventType=${eventType}`,
		};
	}

	if (job.job_type === "template.sync") {
		console.info(`[executeOutboxJob] template sync: job=${jobId}`);
		const syncResult = await syncTemplatesFromMetaInSupabase(
			admin,
			job.workspace_id,
		);
		return {
			jobType: job.job_type,
			summary: `template sync: added=${syncResult.added} updated=${syncResult.updated} unchanged=${syncResult.unchanged} total=${syncResult.total}`,
		};
	}

	if (job.job_type === "agent.run") {
		const agentConfigRaw =
			typeof payload?.agentConfig === "object" && payload.agentConfig
				? (payload.agentConfig as Record<string, unknown>)
				: null;
		const conversationId =
			typeof payload?.conversationId === "string"
				? payload.conversationId
				: null;
		const payloadAgentId =
			typeof payload?.agentId === "string" ? payload.agentId : null;
		const payloadMessageId =
			typeof payload?.messageId === "string" ? payload.messageId : null;
		const payloadMode =
			payload?.mode === "auto_send" || payload?.mode === "draft"
				? (payload.mode as "auto_send" | "draft")
				: null;
		const triggerSource =
			typeof payload?.triggerSource === "string" ? payload.triggerSource : null;

		if (!conversationId || (!agentConfigRaw && !payloadAgentId)) {
			throw new Error(
				`agent.run job ${jobId} missing agentConfig/agentId or conversationId`,
			);
		}

		// Load conversation only inside the job workspace before touching tenant data.
		const convResult = await admin
			.from("conversations")
			.select(
				"id, workspace_id, channel_id, contact_id, service_window_state, service_window_closes_at",
			)
			.eq("id", conversationId)
			.eq("workspace_id", job.workspace_id)
			.maybeSingle();

		if (convResult.error || !convResult.data) {
			throw new Error(
				`agent.run job ${jobId}: conversation ${conversationId} not found in workspace ${job.workspace_id} — ${convResult.error?.message ?? "missing"}`,
			);
		}

		const conversation = convResult.data;

		// BORD-192: when triggered by agentId, hydrate config from ai_agents row.
		let agentConfig: Record<string, unknown> | null = agentConfigRaw;
		if (!agentConfig && payloadAgentId) {
			// biome-ignore lint/suspicious/noExplicitAny: ai_agents not yet in generated types
			const agentRow = await (admin as any)
				.from("ai_agents")
				.select(
					"id, name, provider, model, system_prompt, temperature, max_tokens, tools, use_case, is_active",
				)
				.eq("id", payloadAgentId)
				.eq("workspace_id", conversation.workspace_id)
				.maybeSingle();

			if (agentRow?.error || !agentRow?.data) {
				throw new Error(
					`agent.run job ${jobId}: agent ${payloadAgentId} not found — ${agentRow?.error?.message ?? "missing"}`,
				);
			}
			if (agentRow.data.is_active === false) {
				console.warn(
					`[agent.run] agent ${payloadAgentId} is inactive — skipping job ${jobId}`,
				);
				return {
					jobType: job.job_type,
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
			throw new Error(`agent.run job ${jobId}: unable to resolve agent config`);
		}

		// Load recent messages for the conversation
		const msgsResult = await admin
			.from("messages")
			.select("id, direction, body, created_at")
			.eq("conversation_id", conversationId)
			.order("created_at", { ascending: false })
			.limit(20);

		if (msgsResult.error) {
			throw new Error(`Failed to load messages: ${msgsResult.error.message}`);
		}

		const conversationMessages = (msgsResult.data ?? []).reverse().map((m) => ({
			id: m.id,
			role: (m.direction === "outbound" || m.direction === "system"
				? "assistant"
				: "user") as "user" | "assistant" | "system",
			content: m.body ?? "",
			createdAt: m.created_at,
		}));

		// Resolve agent config fields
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
			typeof agentConfig.temperature === "number"
				? agentConfig.temperature
				: 0.7;
		const maxTokens =
			typeof agentConfig.maxTokens === "number" ? agentConfig.maxTokens : 1024;
		const sendMode = resolveResponseAiSendMode(
			payloadMode,
			agentConfig.sendMode,
		);

		// Resolve the API key for the agent's provider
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
					secretKind
						.toUpperCase()
						.replaceAll("-", "_") as keyof NodeJS.ProcessEnv
				],
		});

		if (!apiKey) {
			throw new Error(
				`agent.run job ${jobId}: no API key found for provider ${provider}`,
			);
		}

		// Execute the agent with execution tracking
		const agentIdStr = (
			typeof agentConfig.id === "string" ? agentConfig.id : jobId
		) as string;
		const { executeAgent } = (await import(_AI_MODULE)) as {
			executeAgent: (
				input: Record<string, unknown>,
			) => Promise<Record<string, unknown>>;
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
					? (agentConfig.tools as Record<string, unknown>[])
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
						// biome-ignore lint/suspicious/noExplicitAny: ai_agent_executions not yet in generated types
						await (admin as any).from("ai_agent_executions").insert({
							id: executionId,
							workspace_id: conversation.workspace_id,
							agent_id: agentIdStr,
							conversation_id: conversationId,
							trigger_type: "inbound_message",
							status: "running",
						});
					} catch {
						// Non-critical — tracking insert failure should not block execution
					}
				},
				onComplete: async (
					executionId: string,
					agentResult: Record<string, unknown>,
				) => {
					try {
						// biome-ignore lint/suspicious/noExplicitAny: ai_agent_executions not yet in generated types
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
									name: tc.name,
									args: tc.args,
									result: tc.result,
									duration_ms: tc.durationMs,
								})),
								result: agentResult.text,
								duration_ms: agentResult.durationMs,
							})
							.eq("id", executionId);
					} catch {
						// Non-critical
					}

					// BORD-219: Record LLM usage telemetry (fail-open)
					try {
						const { recordLlmUsage } = (await import(_AI_MODULE)) as {
							recordLlmUsage: (
								input: Record<string, unknown>,
								usage: Record<string, unknown>,
								status: string,
							) => Promise<void>;
						};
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
								durationMs: agentResult.durationMs,
							},
							"success",
						);
					} catch {
						// Fail-open: telemetry errors must never block the agent pipeline
					}
				},
				onFailure: async (
					executionId: string,
					error: string,
					durationMs: number,
				) => {
					try {
						// biome-ignore lint/suspicious/noExplicitAny: ai_agent_executions not yet in generated types
						await (admin as any)
							.from("ai_agent_executions")
							.update({
								status: "failed",
								error,
								duration_ms: durationMs,
							})
							.eq("id", executionId);
					} catch {
						// Non-critical
					}
				},
			},
		});

		// BORD-192: post-execute policy — handoff, confidence, opt-out, service window.
		// The executor returns `text`, `toolCalls`, `usage`, `finishReason`, `durationMs`.
		// `confidence` and `handoff` are optional forward-compat fields the executor may
		// expose in the future — read them defensively here.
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

		// Naive handoff heuristic: agent text explicitly indicates human handoff.
		const handoffKeywords = [
			"[handoff]",
			"[human]",
			"need a human",
			"transferring to a human",
		];
		const textLower = resultText.toLowerCase();
		const heuristicHandoff = handoffKeywords.some((k) => textLower.includes(k));
		const needsHandoff = handoff || heuristicHandoff;

		// Load contact for opt-out check (BORD-193 partial landing: tolerate missing columns).
		const contactResult = await admin
			.from("contacts")
			.select("id, subscriber_status")
			.eq("id", conversation.contact_id)
			.maybeSingle();
		const contactRow = contactResult.data;
		const optedOut = contactRow?.subscriber_status === "unsubscribed";
		// TODO(BORD-193): if/when consent_state column lands, also gate on it here.

		// 24h WhatsApp service window check.
		const withinWindow = conversation.service_window_state === "open";

		const confidenceOk = confidence === undefined || confidence >= 0.5;
		const canAutoSend =
			sendMode === "auto_send" &&
			!needsHandoff &&
			confidenceOk &&
			!optedOut &&
			withinWindow;

		const createdAt = nowIso();
		let summary: string;
		let auditAction: string;
		let auditEntityId: string | null = null;

		if (needsHandoff) {
			// biome-ignore lint/suspicious/noExplicitAny: needs_human column may not be in generated types yet
			await (admin as any)
				.from("conversations")
				.update({ needs_human: true })
				.eq("id", conversationId);
		}

		if (canAutoSend) {
			// Auto-send path: append outbound message and queue dispatch.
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
						autoReplyMode: payloadMode ?? sendMode,
					} as unknown as Json,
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
				.eq("id", conversationId);

			await queueOutboxJobInSupabase(
				admin,
				{
					channelId: conversation.channel_id,
					jobType: "message.dispatch",
					priority: OUTBOX_PRIORITY.OPERATOR_DISPATCH,
					dedupeKey: `${conversationId}:${insertResult.data.id}`,
					payload: {
						body: resultText as string,
						conversationId,
						messageId: insertResult.data.id,
						sendMode: "freeform",
					},
				},
				job.workspace_id,
			);

			auditEntityId = insertResult.data.id;
			auditAction = "agent_executed";
			summary = `Agent ${agentName} auto-sent reply for conversation ${conversationId}`;
		} else {
			// Draft path: insert into message_drafts for human review.
			const draftReason = needsHandoff
				? "handoff"
				: optedOut
					? "opted_out"
					: !withinWindow
						? "service_window_closed"
						: !confidenceOk
							? "low_confidence"
							: "draft_mode";

			// biome-ignore lint/suspicious/noExplicitAny: message_drafts not yet in generated types
			const draftInsert = await (admin as any)
				.from("message_drafts")
				.insert({
					workspace_id: conversation.workspace_id,
					conversation_id: conversationId,
					source: "ai_agent",
					agent_id: agentConfig.id,
					content: result.text,
					status: "pending",
					metadata: {
						reason: draftReason,
						triggerSource,
						inboundMessageId: payloadMessageId,
						confidence,
						handoff: needsHandoff,
						originalMode:
							payloadMode ?? (sendMode === "auto_send" ? "auto_send" : "draft"),
					} as unknown as Json,
				})
				.select("id")
				.single();

			if (draftInsert?.error) {
				throw new Error(
					`agent.run: failed to insert draft — ${draftInsert.error.message}`,
				);
			}

			auditEntityId =
				typeof draftInsert?.data?.id === "string" ? draftInsert.data.id : null;
			auditAction = "agent_draft_created";
			summary = `Agent ${agentName} proposed draft for conversation ${conversationId} (reason=${draftReason})`;
		}

		await insertAuditLog(admin, {
			workspaceId: conversation.workspace_id,
			actorType: "system",
			action: auditAction,
			entityType: canAutoSend ? "message" : "message_draft",
			entityId: auditEntityId ?? conversationId,
			summary,
		});

		return {
			jobType: job.job_type,
			summary,
		};
	}

	if (job.job_type === "campaign.dispatch") {
		const campaignId =
			typeof payload?.campaignId === "string" ? payload.campaignId : null;
		if (!campaignId)
			throw new Error(`campaign.dispatch job ${jobId} missing campaignId`);
		const result = await dispatchCampaignInSupabase(
			admin,
			campaignId,
			job.workspace_id,
		);
		return {
			jobType: job.job_type,
			summary: `campaign dispatch: dispatched=${result.dispatched} failed=${result.failed} skipped=${result.skipped} total=${result.total}`,
		};
	}

	if (job.job_type === "contacts.import.process") {
		const importId =
			typeof payload?.importId === "string" ? payload.importId : null;
		if (!importId) {
			throw new Error(`contacts.import.process job ${jobId} missing importId`);
		}
		const result = await processContactImportJob(admin, { importId });
		return {
			jobType: job.job_type,
			summary: `contacts import ${importId}: processed=${result.processed} ok=${result.successful} failed=${result.failed} (${result.status})`,
		};
	}

	if (job.job_type === "audio.transcribe") {
		const messageId =
			typeof payload?.messageId === "string" ? payload.messageId : null;
		const mediaS3Key =
			typeof payload?.mediaS3Key === "string" ? payload.mediaS3Key : null;
		const mediaMimeType =
			typeof payload?.mediaMimeType === "string" ? payload.mediaMimeType : null;
		const conversationId =
			typeof payload?.conversationId === "string" ? payload.conversationId : "";
		if (!messageId || !mediaS3Key) {
			throw new Error(
				`audio.transcribe job ${jobId} missing messageId or mediaS3Key`,
			);
		}
		const result = await transcribeAudioMessage(admin, {
			workspaceId: job.workspace_id,
			messageId,
			conversationId,
			mediaS3Key,
			mediaMimeType,
		});
		return {
			jobType: job.job_type,
			summary: result
				? `transcribed message ${messageId} lang=${result.language ?? "?"} provider=${result.providerPass1} pass2=${result.providerPass2 ?? "none"}`
				: `transcription skipped for ${messageId} (no key or STT disabled)`,
		};
	}

	throw new Error(`unsupported outbox job type: ${job.job_type}`);
};
