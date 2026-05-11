import { createAdminClient } from "@repo/database";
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
			.select("id");
		if (channelResult.error) {
			throw new Error(`channels_stop_failed: ${channelResult.error.message}`);
		}

		const campaignsResult = await admin
			.from("campaigns")
			.select("id, metadata")
			.eq("workspace_id", workspaceId);
		if (campaignsResult.error) {
			throw new Error(
				`campaigns_load_failed: ${campaignsResult.error.message}`,
			);
		}
		const campaignRows = (campaignsResult.data ?? []) as Array<{
			id: string;
			metadata: unknown;
		}>;
		let campaignsUpdated = 0;
		for (const campaign of campaignRows) {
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
				.select("id");
			if (result.error) {
				throw new Error(`campaign_stop_failed: ${result.error.message}`);
			}
			campaignsUpdated += result.data?.length ?? 0;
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

		const conversationsResult = await admin
			.from("conversations")
			.update({ needs_human: true })
			.eq("workspace_id", workspaceId)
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

		const auditResult = await admin.from("audit_logs").insert({
			workspace_id: workspaceId,
			actor_user_id: userId,
			actor_type: "operator",
			action: "ai.stop_all",
			entity_type: "workspace",
			entity_id: workspaceId,
			metadata: { stoppedAt, reason: STOP_REASON, ...counts },
		});
		const auditLogged = !auditResult.error;
		if (auditResult.error) {
			console.error("[stop-ai] audit log insert failed", auditResult.error);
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
		return NextResponse.json({ error: "stop_ai_failed" }, { status: 500 });
	}
};
