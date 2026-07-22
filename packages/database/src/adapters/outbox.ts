import type { OutboxJob } from "@repo/domain";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Row, TablesInsert, TablesUpdate } from "../../types";
import { transcribeAudioMessage } from "./audio-transcription";
import { dispatchCampaignInSupabase } from "./campaigns";
import { processContactImportJob } from "./contact-imports";
import { resumeJourneyRun, startJourneyRun } from "./journey-engine";
import { dispatchMessageViaMetaInSupabase } from "./messages";
import { dispatchMetaCapiEventInSupabase } from "./meta-capi-dispatch";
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
	excludeJobTypes?: readonly string[],
	includeJobTypes?: readonly string[],
): Promise<OutboxJob | null> => {
	// When workspaceId is provided, validate it exists; otherwise the worker
	// claims jobs across all workspaces (DB function supports NULL param).
	if (workspaceId) {
		await resolveWorkspaceContext(admin, { workspaceId });
	}

	// Use the atomic claim_next_outbox_job DB function which uses
	// SELECT FOR UPDATE SKIP LOCKED to prevent double-processing under
	// concurrent workers - no retry loop required.
	//
	// excludeJobTypes lets a reserved subset of worker loops claim ONLY fast jobs
	// (skipping slow 30-60s LLM draft jobs) so the inbound-persistence / outbound-
	// dispatch fast path can never be fully starved by a proactive-draft flood.
	// includeJobTypes is the symmetric SLOW lane: a loop that claims ONLY the slow
	// LLM job types, so draft generation can never be starved by a deep
	// lower-priority dispatch backlog (2026-07-08 incident: a rate-limit-paced
	// campaign's priority-30 message.dispatch backlog starved priority-55
	// proactive drafts for 6 hours). Omitting both preserves "claim anything".
	const result = await admin.rpc("claim_next_outbox_job", {
		p_workspace_id: workspaceId ?? undefined,
		...(excludeJobTypes && excludeJobTypes.length > 0
			? { p_exclude_job_types: excludeJobTypes as string[] }
			: {}),
		...(includeJobTypes && includeJobTypes.length > 0
			? { p_include_job_types: includeJobTypes as string[] }
			: {}),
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

/**
 * Claims only customer-visible realtime work for a reserved worker lane.
 *
 * The DB predicate intentionally excludes campaign templates and delivery-status
 * webhooks even when an operator/script assigns them a numerically higher
 * priority. This keeps inbound messages and customer-visible outbound work,
 * including non-campaign transactional templates, moving during receipt storms.
 */
export const claimNextRealtimeOutboxJobFromSupabase = async (
	admin: SupabaseClient<Database>,
	workspaceId?: string,
): Promise<OutboxJob | null> => {
	if (workspaceId) {
		await resolveWorkspaceContext(admin, { workspaceId });
	}

	// Generated Supabase types lag the additive RPC migration during the required
	// migrate-before-worker rollout.
	// biome-ignore lint/suspicious/noExplicitAny: additive RPC type lag
	const result = await (admin as any).rpc("claim_next_realtime_outbox_job", {
		p_workspace_id: workspaceId ?? undefined,
	});

	if (result.error) {
		throw new Error(`claim next realtime outbox job: ${result.error.message}`);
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
		.eq("status", "running")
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
		.eq("status", "running")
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
	// Step 1: read the current attempts value only while the worker still owns
	// the lease. A STOP AI cancellation can flip running -> cancelled while the
	// worker is handling a provider error; do not resurrect cancelled rows.
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const readResult = await (admin as any)
		.from("outbox_jobs")
		.select("attempts")
		.eq("id", jobId)
		.eq("status", "running")
		.maybeSingle();

	const currentAttempts: number =
		typeof readResult.data?.attempts === "number"
			? readResult.data.attempts
			: 0;

	// Step 2: write rate_limited status + incremented attempts.
	// biome-ignore lint/suspicious/noExplicitAny: Supabase dynamic query builder
	const updateResult = await (admin as any)
		.from("outbox_jobs")
		.update({
			status: "rate_limited",
			retry_after: retryAfterIso,
			attempts: currentAttempts + 1,
		})
		.eq("id", jobId)
		.eq("status", "running")
		.select("*")
		.maybeSingle();

	if (updateResult.error) {
		throw new Error(`rate limit outbox job: ${updateResult.error.message}`);
	}

	return updateResult.data ? mapOutboxRow(updateResult.data) : null;
};

const isOutboxJobCancelled = async (
	admin: SupabaseClient<Database>,
	input: { readonly jobId: string; readonly workspaceId: string },
): Promise<boolean> => {
	const result = await admin
		.from("outbox_jobs")
		.select("id, status")
		.eq("id", input.jobId)
		.eq("workspace_id", input.workspaceId)
		.maybeSingle();
	if (result.error) {
		throw new Error(`read outbox cancellation state: ${result.error.message}`);
	}
	return result.data?.status === "cancelled";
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

	if (job.status !== "running") {
		return {
			jobType: job.job_type,
			summary: `skipped outbox job ${jobId}: status ${job.status}`,
		};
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

	if (job.job_type === "meta.capi.dispatch") {
		const eventId =
			typeof payload?.eventId === "string" ? payload.eventId : null;
		if (!eventId) throw new Error(`outbox job ${jobId} is missing eventId`);
		const result = await dispatchMetaCapiEventInSupabase(admin, {
			eventId,
			workspaceId: job.workspace_id,
		});
		return { jobType: job.job_type, summary: result.summary };
	}

	if (job.job_type === "message.reaction.dispatch") {
		const result = await dispatchMessageViaMetaInSupabase(admin, {
			...job,
			job_type: "message.dispatch",
		} as Row<"outbox_jobs">);
		if (!result) {
			return { jobType: job.job_type, summary: "reaction dispatch failed" };
		}
		return {
			jobType: job.job_type,
			summary: `dispatched reaction message ${result.message.id} as ${result.providerMessageId} (${result.providerStatus})`,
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
			isCancelled: () =>
				isOutboxJobCancelled(admin, {
					jobId,
					workspaceId: job.workspace_id,
				}),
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
			isCancelled: () =>
				isOutboxJobCancelled(admin, {
					jobId,
					workspaceId: job.workspace_id,
				}),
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
		throw new Error(
			`agent.run job ${jobId} must be executed by the worker Response AI runtime`,
		);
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

	if (job.job_type === "ctwa.attribution.enrich") {
		const attributionId =
			typeof payload?.attributionId === "string" ? payload.attributionId : null;
		if (!attributionId) {
			throw new Error(
				`ctwa.attribution.enrich job ${jobId} missing attributionId`,
			);
		}
		const { enrichCtwaAttributionInSupabase } = await import(
			"./ctwa-attribution-enrichment"
		);
		const result = await enrichCtwaAttributionInSupabase(admin, {
			attributionId,
			workspaceId: job.workspace_id,
		});
		return {
			jobType: job.job_type,
			summary: `${result.enrichmentStatus}: ${result.summary}`,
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
