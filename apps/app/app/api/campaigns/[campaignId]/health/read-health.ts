import type { Database } from "@repo/database/types";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import {
	campaignRunHealthSchema,
	dispatchCounts,
	recipientCounts,
} from "@/lib/campaign-run-health";

// A non-null FK can reference an inbound or foreign message. Count only links
// to scoped outbound messages, even if they do not have a provider ID yet.
const recipientKeys = [
	...Object.keys(
		recipientCounts.omit({ queuedUnlinked: true, acceptedUnlinked: true })
			.shape,
	),
	"queuedLinked",
	"acceptedLinked",
];
const providerKeys = ["providerIds", "failedWithProviderId"];
const linkedKeys = [
	"linked",
	"queuedLinked",
	"acceptedLinked",
	...providerKeys,
];
const dispatch = ["campaign", "message"].flatMap((type) =>
	Object.keys(dispatchCounts.shape).map((status) => ({
		type,
		status,
		alias: `${type}_${status}`,
	})),
);

// Jobs join through the campaign's workspace FK, then match the payload campaignId.
const jobProjection = [...dispatch.map(({ alias }) => alias), "stale"]
	.map((alias) => `${alias}:outbox_jobs(count)`)
	.join(",");

// One SQL snapshot. Independent count embeds avoid multiplying recipients by jobs
// or transferring rows. The empty !inner embed filters by the outbound FK, not
// response_inbound_message_id; projecting message fields would break the count.
const projection = [
	"id,status",
	...recipientKeys.map((key) => {
		const join = linkedKeys.includes(key)
			? ",msg:messages!campaign_recipients_message_id_fkey!inner()"
			: "";
		return `${key}:campaign_recipients(count${join})`;
	}),
	`jobs:workspaces!campaigns_workspace_id_fkey(${jobProjection})`,
].join(",");

const aggregate = z
	.tuple([z.object({ count: z.int().nonnegative() })])
	.transform(([{ count }]) => count);
const rowSchema = z.looseObject({
	id: z.uuid(),
	status: z.string(),
	jobs: z.record(z.string(), aggregate),
});

// Leased jobs have an explicit expiry. Use the legacy sweep's ten minutes for
// unleased runs and as a diagnostic grace period *after* a job is due.
const GRACE_MS = 10 * 60 * 1000;

export async function readCampaignRunHealth(
	admin: SupabaseClient<Database>,
	workspaceId: string,
	campaignId: string,
) {
	const now = Date.now();
	const checkedAt = new Date(now).toISOString();
	const cutoff = new Date(now - GRACE_MS).toISOString();
	const query = admin
		.from("campaigns")
		.select(projection)
		.eq("workspace_id", workspaceId)
		.eq("id", campaignId)
		.eq("jobs.id", workspaceId)
		.eq("queued.status", "queued")
		.eq("queuedLinked.status", "queued")
		.eq("accepted.status", "accepted")
		.eq("acceptedLinked.status", "accepted")
		.in("delivered.status", ["delivered", "read"])
		.eq("read.status", "read")
		.eq("failed.status", "failed")
		.eq("failedWithProviderId.status", "failed")
		.eq("skippedOptOut.status", "failed")
		.eq("skippedOptOut.error_code", "skipped_opt_out");
	for (const key of recipientKeys) query.eq(`${key}.workspace_id`, workspaceId);
	for (const key of linkedKeys) {
		query
			.eq(`${key}.msg.workspace_id`, workspaceId)
			.eq(`${key}.msg.direction`, "outbound");
		if (providerKeys.includes(key))
			query.filter(`${key}.msg.provider_message_id`, "match", "\\S");
	}
	for (const { alias, type, status } of dispatch) {
		query
			.eq(`jobs.${alias}.job_type`, `${type}.dispatch`)
			.eq(`jobs.${alias}.status`, status)
			.eq(`jobs.${alias}.payload->>campaignId`, campaignId);
	}
	const { data, error } = await query
		.eq("jobs.stale.payload->>campaignId", campaignId)
		.in("jobs.stale.job_type", ["campaign.dispatch", "message.dispatch"])
		.in("jobs.stale.status", Object.keys(dispatchCounts.shape))
		.or(
			[
				`and(status.eq.running,lease_expires_at.lt.${checkedAt})`,
				`and(status.eq.running,lease_expires_at.is.null,started_at.lt.${cutoff})`,
				`and(status.eq.pending,scheduled_at.lt.${cutoff},updated_at.lt.${cutoff})`,
				`and(status.eq.rate_limited,scheduled_at.lt.${cutoff},updated_at.lt.${cutoff},or(retry_after.is.null,retry_after.lt.${cutoff}))`,
			].join(","),
			{ referencedTable: "jobs.stale" },
		)
		.limit(1)
		.abortSignal(AbortSignal.timeout(10_000));
	if (error) throw new Error("campaign_health_unavailable");
	const [row] = rowSchema.array().max(1).parse(data);
	if (!row) return null;
	if (row.id !== campaignId) throw new Error("campaign_health_scope_mismatch");
	const jobs = (type: string) =>
		Object.fromEntries(
			dispatch
				.filter((job) => job.type === type)
				.map(({ alias, status }) => [status, row.jobs[alias]]),
		);
	const { queuedLinked, acceptedLinked, ...recipients } = Object.fromEntries(
		recipientKeys.map((key) => [key, aggregate.parse(row[key])]),
	);
	return campaignRunHealthSchema.parse({
		campaignId,
		campaignStatus: row.status,
		checkedAt,
		recipients: {
			...recipients,
			queuedUnlinked: recipients.queued - queuedLinked,
			acceptedUnlinked: recipients.accepted - acceptedLinked,
		},
		jobs: {
			campaign: jobs("campaign"),
			message: jobs("message"),
			stale: row.jobs.stale,
		},
	});
}
