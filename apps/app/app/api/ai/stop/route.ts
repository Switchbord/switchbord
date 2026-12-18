import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireOperationsAccess } from "@/lib/settings-auth";

const AI_JOB_TYPES = [
	"agent.run",
	"campaign.responder.draft",
	"journey_trigger",
	"journey.trigger.legacy",
	"journey_resume",
	"journey_resume.legacy",
	"journey.resume",
] as const;

const ACTIVE_JOB_STATUSES = ["pending", "running", "rate_limited"] as const;

const STOP_REASON = "operator_stop_ai_kill_switch";
const CAMPAIGN_COLUMNS = "id, metadata, updated_at";
const MAX_CAMPAIGN_WRITES = 3;

const isRecord = (value: unknown): value is Record<string, unknown> =>
	Boolean(value) && typeof value === "object" && !Array.isArray(value);

const stopCampaignMetadata = (
	metadata: unknown,
	stoppedAt: string,
	userId: string,
) => {
	const base = isRecord(metadata) ? metadata : {};
	const flowAutomation = isRecord(base.flowAutomation)
		? base.flowAutomation
		: {};
	const responderAutomation = isRecord(base.responderAutomation)
		? base.responderAutomation
		: {};
	return {
		...base,
		flowAutomation: { ...flowAutomation, enabled: false },
		responderAutomation: { ...responderAutomation, enabled: false },
		aiResponderStopped: { stoppedAt, reason: STOP_REASON, userId },
	};
};

export const POST = async () => {
	try {
		const { workspaceId, userId } = await requireOperationsAccess();
		const admin = createAdminClient();
		const stoppedAt = new Date().toISOString();

		const channelResult = await admin
			.from("channels")
			.update({ auto_reply_mode: "off", auto_reply_agent_id: null })
			.eq("workspace_id", workspaceId)
			// Idempotency: only count channels that actually transitioned.
			// Without this filter, a re-press would re-update already-off
			// channels and falsely report `channelsUpdated > 0`, which would
			// also trigger a duplicate audit_logs row.
			.neq("auto_reply_mode", "off")
			.select("id");
		if (channelResult.error) {
			throw new Error(`channels_stop_failed: ${channelResult.error.message}`);
		}

		// Idempotency: clobbering metadata.aiResponderStopped on every press
		// would lose the original stoppedAt/userId pair. Only stamp it on
		// campaigns that haven't been stopped yet.
		const campaignsResult = await admin
			.from("campaigns")
			.select(CAMPAIGN_COLUMNS)
			.eq("workspace_id", workspaceId);
		if (campaignsResult.error) {
			throw new Error(
				`campaigns_load_failed: ${campaignsResult.error.message}`,
			);
		}
		let campaignsUpdated = 0;
		let campaignConflict = false;
		for (const snapshot of campaignsResult.data ?? []) {
			let campaign = snapshot;
			for (let attempt = 0; ; attempt++) {
				const existing = isRecord(campaign.metadata) ? campaign.metadata : {};
				if (isRecord(existing.aiResponderStopped)) break;
				if (attempt === MAX_CAMPAIGN_WRITES) {
					// Continue stopping the remaining AI jobs even under contention.
					campaignConflict = true;
					break;
				}
				const metadata = stopCampaignMetadata(
					campaign.metadata,
					stoppedAt,
					userId,
				);
				const result = await admin
					.from("campaigns")
					.update({ metadata })
					.eq("workspace_id", workspaceId)
					.eq("id", campaign.id)
					.eq("updated_at", campaign.updated_at)
					.select("id");
				if (result.error) {
					throw new Error(`campaign_stop_failed: ${result.error.message}`);
				}
				if (result.data?.length) {
					campaignsUpdated++;
					break;
				}
				// A dispatch, settlement or competing stop won. Reapply only the
				// stop fields to fresh metadata; never lose a drain or audit marker.
				const fresh = await admin
					.from("campaigns")
					.select(CAMPAIGN_COLUMNS)
					.eq("workspace_id", workspaceId)
					.eq("id", campaign.id)
					.maybeSingle();
				if (fresh.error)
					throw new Error(`campaigns_load_failed: ${fresh.error.message}`);
				if (!fresh.data) break;
				campaign = fresh.data;
			}
		}

		const jobResult = await admin
			.from("outbox_jobs")
			.update({
				status: "cancelled",
				last_error: "cancelled_stop_ai_kill_switch",
				finished_at: stoppedAt,
			})
			.eq("workspace_id", workspaceId)
			.in("job_type", [...AI_JOB_TYPES])
			.in("status", [...ACTIVE_JOB_STATUSES])
			.select("id, job_type");
		if (jobResult.error) {
			throw new Error(`ai_jobs_cancel_failed: ${jobResult.error.message}`);
		}

		// Conversation handoff: only flip needs_human on ACTIVE conversations.
		// Updating every historical row would write-amplify across millions of
		// archived/closed/spam threads, pollute the inbox 'needs human' counter,
		// and trigger realtime fanout for every consumer. We scope to threads
		// where status is open/pending and the conversation isn't already
		// flagged for human review (idempotency).
		const conversationsResult = await admin
			.from("conversations")
			.update({ needs_human: true })
			.eq("workspace_id", workspaceId)
			.in("status", ["open", "waiting"])
			.eq("needs_human", false)
			.select("id");
		if (conversationsResult.error) {
			throw new Error(
				`conversation_handoff_failed: ${conversationsResult.error.message}`,
			);
		}

		const draftResult = await admin
			.from("message_drafts")
			.update({ status: "rejected" })
			.eq("workspace_id", workspaceId)
			.eq("status", "pending")
			.select("id");
		if (draftResult.error) {
			throw new Error(`draft_reject_failed: ${draftResult.error.message}`);
		}

		const counts = {
			channelsUpdated: channelResult.data?.length ?? 0,
			campaignsUpdated,
			activeJobsCancelled: jobResult.data?.length ?? 0,
			conversationsMarkedNeedsHuman: conversationsResult.data?.length ?? 0,
			pendingDraftsRejected: draftResult.data?.length ?? 0,
		};

		// Idempotency: only emit an audit log entry when SOMETHING was actually
		// stopped. A no-op double-press on a fully-quiescent workspace doesn't
		// generate duplicate rows.
		const stoppedSomething =
			counts.channelsUpdated > 0 ||
			counts.campaignsUpdated > 0 ||
			counts.activeJobsCancelled > 0 ||
			counts.conversationsMarkedNeedsHuman > 0 ||
			counts.pendingDraftsRejected > 0;
		let auditLogged = false;
		if (stoppedSomething) {
			const auditResult = await admin.from("audit_logs").insert({
				workspace_id: workspaceId,
				actor_user_id: userId,
				actor_type: "operator",
				action: "ai.stop_all",
				entity_type: "workspace",
				entity_id: workspaceId,
				metadata: { stoppedAt, reason: STOP_REASON, ...counts },
			});
			auditLogged = !auditResult.error;
			if (auditResult.error) {
				console.error("[stop-ai] audit log insert failed", auditResult.error);
			}
		}

		if (campaignConflict) {
			return NextResponse.json(
				{
					ok: false,
					error: "campaign_stop_conflict",
					stoppedAt,
					auditLogged,
					...counts,
				},
				{ status: 409 },
			);
		}
		return NextResponse.json({ ok: true, stoppedAt, auditLogged, ...counts });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[stop-ai] kill switch failed", error);
		captureException(error);
		return NextResponse.json({ error: "stop_ai_failed" }, { status: 500 });
	}
};
