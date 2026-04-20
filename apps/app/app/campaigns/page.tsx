import {
	getCampaignComparisonV2,
	listCampaigns,
	listConversations,
	listTags,
	listTemplates,
} from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { CampaignsWorkspace } from "@/components/campaigns-workspace";
import { computeCampaignPerformance } from "@/lib/performance-data";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "Campaigns" };

const CampaignsPage = async () => {
	const { workspaceId } = await requireSettingsAccess();
	const [campaigns, templates, tags, conversations, comparisonRows] =
		await Promise.all([
			listCampaigns(workspaceId),
			listTemplates(200, 0, workspaceId),
			listTags(workspaceId),
			listConversations(200, 0, workspaceId),
			getCampaignComparisonV2(workspaceId),
		]);

	const campaignPerformance = computeCampaignPerformance(
		campaigns,
		conversations,
	);

	return (
		<AppShell
			description="Campaign snapshots, queue-safe scheduling, and throughput-aware execution."
			title="Campaigns"
		>
			<CampaignsWorkspace
				initialCampaigns={campaigns}
				templates={templates}
				tags={tags}
				campaignPerformance={campaignPerformance}
				comparisonRows={comparisonRows}
			/>
		</AppShell>
	);
};

export default CampaignsPage;
