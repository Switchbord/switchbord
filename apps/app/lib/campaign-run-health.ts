import { Constants } from "@repo/database/types";
import { z } from "zod";

const count = z.int().nonnegative();
export const recipientCounts = z.object({
	total: count,
	queued: count,
	queuedUnlinked: count,
	accepted: count,
	acceptedUnlinked: count,
	linked: count,
	providerIds: count,
	delivered: count,
	read: count,
	failed: count,
	failedWithProviderId: count,
	skippedOptOut: count,
});

export const dispatchCounts = z.object({
	pending: count,
	running: count,
	rate_limited: count,
});

const jobCount = (jobs: z.infer<typeof dispatchCounts>) =>
	jobs.pending + jobs.running + jobs.rate_limited;

// Validate at both boundaries. A missing count must never become a reassuring zero.
export const campaignRunHealthSchema = z
	.object({
		campaignId: z.uuid(),
		campaignStatus: z.enum(Constants.public.Enums.campaign_status),
		checkedAt: z.iso.datetime(),
		recipients: recipientCounts,
		jobs: z.object({
			campaign: dispatchCounts,
			message: dispatchCounts,
			stale: count,
		}),
	})
	.refine(
		({ recipients: r, jobs }) =>
			r.queuedUnlinked <= r.queued &&
			r.acceptedUnlinked <= r.accepted &&
			r.queued + r.accepted + r.delivered + r.failed <= r.total &&
			r.read <= r.delivered &&
			r.skippedOptOut <= r.failed &&
			r.linked + r.queuedUnlinked + r.acceptedUnlinked <= r.total &&
			r.queued -
				r.queuedUnlinked +
				(r.accepted - r.acceptedUnlinked) +
				r.failedWithProviderId <=
				r.linked &&
			r.providerIds <= r.linked &&
			r.failedWithProviderId <= r.failed &&
			r.failedWithProviderId <= r.providerIds &&
			jobs.stale <= jobCount(jobs.campaign) + jobCount(jobs.message),
	)
	.transform((evidence) => {
		const { campaignStatus, recipients: r, jobs } = evidence;
		const campaignJobs = jobCount(jobs.campaign);
		const messageJobs = jobCount(jobs.message);
		const hasJobs = campaignJobs + messageJobs > 0;
		const missingProviderIds = r.total - r.providerIds;
		const failedWithoutId = r.failed - r.failedWithProviderId;
		const attention: string[] = [];
		if (
			campaignStatus === "draft" &&
			(r.total !== r.queuedUnlinked || hasJobs)
		) {
			attention.push("partialDraft");
		}
		if (campaignStatus === "running" && r.queued > 0 && !campaignJobs) {
			attention.push("queueWithoutDispatch");
		} else if (campaignStatus === "running" && !hasJobs) {
			attention.push("runningWithoutJobs");
		}
		if (r.acceptedUnlinked) attention.push("unlinkedAccepted");
		if (
			!messageJobs &&
			missingProviderIds >
				r.queuedUnlinked + r.acceptedUnlinked + failedWithoutId
		) {
			attention.push("missingProvider");
		}
		if (jobs.stale) attention.push("staleJobs");
		if (r.failed) attention.push("failures");
		return {
			...evidence,
			recipients: {
				...r,
				missingProviderIds,
				linkedMissingProviderIds: r.linked - r.providerIds,
			},
			state: attention.length
				? "attention"
				: hasJobs
					? "jobs_present"
					: "no_jobs",
			attention,
		};
	});

export type RunHealth = z.infer<typeof campaignRunHealthSchema>;
