import {
	type DueCampaignRow,
	dispatchCampaign,
	getDueScheduledCampaigns,
	markCampaignFailed,
	markCampaignProcessing,
	markCampaignSent,
} from "@repo/database";
import { createLogger } from "@repo/observability";

const logger = createLogger("campaign-scheduler");

/** Result of processing one scheduled campaign. */
export interface CampaignProcessResult {
	readonly campaignId: string;
	readonly workspaceId: string;
	readonly status: "dispatched" | "skipped" | "failed";
	readonly detail?: string;
}

/**
 * processScheduledCampaigns — main entry point for the campaign scheduler.
 * Fetches all due campaigns across all workspaces and processes each one:
 *   1. Mark as processing (atomically — prevents double-processing)
 *   2. Execute broadcast via the existing dispatch engine
 *   3. Mark as sent (completed) or failed
 *
 * Can be called from a cron job or interval timer.
 */
export const processScheduledCampaigns = async (): Promise<
	readonly CampaignProcessResult[]
> => {
	const results: CampaignProcessResult[] = [];

	let dueCampaigns: readonly DueCampaignRow[];

	try {
		dueCampaigns = await getDueScheduledCampaigns();
	} catch (error) {
		logger.error("Failed to fetch due scheduled campaigns", {
			err: error,
		});
		return results;
	}

	if (dueCampaigns.length === 0) {
		logger.debug("No scheduled campaigns are due");
		return results;
	}

	logger.info("Found due scheduled campaigns", {
		count: dueCampaigns.length,
	});

	for (const campaign of dueCampaigns) {
		const result = await processOneCampaign(campaign);
		results.push(result);
	}

	const dispatched = results.filter((r) => r.status === "dispatched").length;
	const skipped = results.filter((r) => r.status === "skipped").length;
	const failed = results.filter((r) => r.status === "failed").length;

	logger.info("Campaign scheduler run complete", {
		total: results.length,
		dispatched,
		skipped,
		failed,
	});

	return results;
};

/**
 * processOneCampaign — handles a single scheduled campaign end-to-end.
 */
const processOneCampaign = async (
	campaign: DueCampaignRow,
): Promise<CampaignProcessResult> => {
	const { id: campaignId, workspace_id: workspaceId, name } = campaign;

	// Step 1: Atomically mark as processing (running) — only if still scheduled
	let claimed: boolean;
	try {
		claimed = await markCampaignProcessing(campaignId);
	} catch (error) {
		logger.error("Failed to mark campaign as processing", {
			campaignId,
			err: error,
		});
		return {
			campaignId,
			workspaceId,
			status: "failed",
			detail: `markProcessing error: ${error instanceof Error ? error.message : "unknown"}`,
		};
	}

	if (!claimed) {
		logger.info("Campaign already claimed by another worker, skipping", {
			campaignId,
		});
		return {
			campaignId,
			workspaceId,
			status: "skipped",
			detail: "already claimed",
		};
	}

	logger.info("Processing scheduled campaign", {
		campaignId,
		workspaceId,
		name,
	});

	// Step 2: Execute broadcast via dispatch engine
	try {
		const dispatchResult = await dispatchCampaign(campaignId, workspaceId);

		logger.info("Campaign dispatch complete", {
			campaignId,
			dispatched: dispatchResult.dispatched,
			failed: dispatchResult.failed,
			skipped: dispatchResult.skipped,
			total: dispatchResult.total,
		});

		// Step 3a: Mark as sent (completed)
		try {
			await markCampaignSent(campaignId);
		} catch (markError) {
			// Non-fatal: the broadcast was already sent successfully
			logger.warn(
				"Failed to mark campaign as completed after successful dispatch",
				{
					campaignId,
					err: markError,
				},
			);
		}

		return {
			campaignId,
			workspaceId,
			status: "dispatched",
			detail: `dispatched=${dispatchResult.dispatched}, failed=${dispatchResult.failed}, total=${dispatchResult.total}`,
		};
	} catch (error) {
		const errorMessage =
			error instanceof Error ? error.message : "unknown dispatch error";

		logger.error("Campaign dispatch failed", {
			campaignId,
			err: error,
		});

		// Step 3b: Mark as failed
		try {
			await markCampaignFailed(campaignId, errorMessage);
		} catch (markError) {
			logger.warn("Failed to mark campaign as failed", {
				campaignId,
				err: markError,
			});
		}

		return {
			campaignId,
			workspaceId,
			status: "failed",
			detail: errorMessage,
		};
	}
};
