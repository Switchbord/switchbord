import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json, Row } from "../../types";
import { nowIso } from "./shared";

type Admin = SupabaseClient<Database>;
type Campaign = Pick<
	Row<"campaigns">,
	"id" | "workspace_id" | "updated_at" | "metadata"
>;

// Only a producer that reached its last batch (or a failed scheduler claim)
// registers a drain. Never infer that old running campaigns should be closed.
const DRAIN_TARGET = "dispatchSettlementV1";
const COLUMNS = "id, workspace_id, updated_at, metadata";
const PAGE_SIZE = 50;

const hasRows = (result: {
	readonly data: unknown;
	readonly error: { readonly message: string } | null;
}): boolean => {
	if (result.error || !Array.isArray(result.data)) {
		throw new Error(
			`campaign settlement: ${result.error?.message ?? "missing rows"}`,
		);
	}
	return result.data.length > 0;
};

const campaignMetadata = ({ metadata }: Campaign) => {
	if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
		throw new Error("campaign settlement: invalid metadata");
	}
	return metadata;
};

// The order matters: a producer claims queued -> accepted without a link,
// inserts the job, THEN links the message. Checking jobs first or in parallel
// could miss both a claim and its newly committed child. No due-time filter:
// scheduled, parked and rate-limited sends must all keep their campaign active.
const dispatchBlocker = async (
	admin: Admin,
	campaign: Campaign,
	failing: boolean,
) => {
	const recipients = () =>
		admin
			.from("campaign_recipients")
			.select("id")
			.eq("workspace_id", campaign.workspace_id)
			.eq("campaign_id", campaign.id);
	if (!failing && hasRows(await recipients().eq("status", "queued").limit(1))) {
		return "queued";
	}
	if (
		hasRows(
			await recipients()
				.eq("status", "accepted")
				.is("message_id", null)
				.limit(1),
		)
	) {
		return "claimed";
	}
	return (await hasDispatchJobs(admin, campaign, "active")) ? "jobs" : null;
};

const hasDispatchJobs = async (
	admin: Admin,
	campaign: Campaign,
	scope: "active" | "any",
) => {
	const jobs = admin
		.from("outbox_jobs")
		.select("id")
		.eq("workspace_id", campaign.workspace_id)
		.in("job_type", ["campaign.dispatch", "message.dispatch"]);
	if (scope === "active")
		jobs.in("status", ["pending", "rate_limited", "running"]);
	// Older producers copied the request spelling into JSON. The guard casts
	// to uuid, accepting mixed case, enclosing braces and optional hyphens
	// after any four hex digits. Match only this UUID, without rewriting jobs
	// or casting unrelated (possibly malformed) JSON. Never interpolate input.
	const hex = campaign.id.replaceAll("-", "");
	if (/^[0-9a-f]{32}$/i.test(hex)) {
		const uuid = hex.match(/.{4}/g)?.join("-?");
		jobs.filter("payload->>campaignId", "imatch", `^(${uuid}|[{]${uuid}[}])$`);
	} else {
		jobs.eq("payload->>campaignId", campaign.id);
	}
	return hasRows(await jobs.limit(1));
};

// A system launch retry can repair a missing first enqueue, not restart a
// dispatch. The scheduler can claim recipients directly, without a producer
// job. Terminal jobs and unlinked or previously attempted claims count too.
export const hasCampaignDispatchHistoryInSupabase = async (
	admin: Admin,
	campaign: Campaign,
) => {
	if (campaignMetadata(campaign)[DRAIN_TARGET] != null) return true;
	const touched = await admin
		.from("campaign_recipients")
		.select("id")
		.eq("workspace_id", campaign.workspace_id)
		.eq("campaign_id", campaign.id)
		.or(
			"status.neq.queued,message_id.not.is.null,attempt_count.gt.0,last_attempt_at.not.is.null",
		)
		.limit(1);
	return hasRows(touched) || hasDispatchJobs(admin, campaign, "any");
};

/** Completion means the dispatch queue drained, not provider success or delivery. */
const trySettleCampaign = async (
	admin: Admin,
	campaign: Campaign,
	dispatchError?: string,
) => {
	const raw = campaignMetadata(campaign);
	const target =
		dispatchError !== undefined || raw[DRAIN_TARGET] === "failed"
			? "failed"
			: "completed";
	const blocker = await dispatchBlocker(admin, campaign, target === "failed");
	if (blocker === "queued") return blocker;
	if (blocker && raw[DRAIN_TARGET] === target) return blocker;

	const metadata: Record<string, Json | undefined> = { ...raw };
	if (dispatchError !== undefined) {
		metadata.lastError = dispatchError;
		metadata.failedAt = nowIso();
	}
	if (blocker) metadata[DRAIN_TARGET] = target;
	else delete metadata[DRAIN_TARGET];

	// A pause/cancellation, another finalizer or a concurrent metadata edit
	// wins. Use the original timestamp, including PostgreSQL microseconds.
	const result = await admin
		.from("campaigns")
		.update(blocker ? { metadata } : { status: target, metadata })
		.eq("workspace_id", campaign.workspace_id)
		.eq("id", campaign.id)
		.eq("status", "running")
		.eq("updated_at", campaign.updated_at)
		.select("id");
	return hasRows(result) ? (blocker ?? "settled") : "stale";
};

/**
 * Register the drain against the producer's snapshot. A batch can take long
 * enough to race a metadata edit. Retry only the settlement, not the batch,
 * with freshly read metadata and all blockers checked again. The periodic
 * recheck already has a durable marker and can simply wait for its next tick.
 */
export const settleCampaignDispatchInSupabase = async (
	admin: Admin,
	campaign: Campaign,
	dispatchError?: string,
) => {
	const result = await trySettleCampaign(admin, campaign, dispatchError);
	if (result !== "stale") return result;
	const { data, error } = await admin
		.from("campaigns")
		.select(COLUMNS)
		.eq("workspace_id", campaign.workspace_id)
		.eq("id", campaign.id)
		.eq("status", "running")
		.maybeSingle();
	if (error) throw new Error(`reload draining campaign: ${error.message}`);
	if (!data) return "inactive";
	const retry = await trySettleCampaign(admin, data, dispatchError);
	if (retry === "stale")
		throw new Error("campaign settlement: concurrent edits");
	return retry;
};

/**
 * The existing scheduler tick also observes completions, dead letters (including
 * lease expiry) and cancellations. No per-message reads, resends or new jobs.
 */
export const settleDrainingCampaignsInSupabase = async (admin: Admin) => {
	let after: string | undefined;
	for (;;) {
		let query = admin
			.from("campaigns")
			.select(COLUMNS)
			.eq("status", "running")
			.in(`metadata->>${DRAIN_TARGET}`, ["completed", "failed"])
			.order("id")
			.limit(PAGE_SIZE);
		if (after) query = query.gt("id", after);
		const { data, error } = await query;
		if (error || !data) {
			throw new Error(
				`list draining campaigns: ${error?.message ?? "missing rows"}`,
			);
		}
		for (const campaign of data) {
			try {
				await trySettleCampaign(admin, campaign);
			} catch {
				// A single failed read must not starve other campaigns. The durable
				// marker is still present, so the next tick can safely try again.
				console.warn("[campaign-settlement] deferred", {
					campaignId: campaign.id,
				});
			}
		}
		if (data.length < PAGE_SIZE) return;
		after = data[data.length - 1].id;
	}
};
