import { listCampaigns, listConversations } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { CampaignPerformanceTab } from "@/components/campaign-performance-tab";
import { computeCampaignPerformance } from "@/lib/performance-data";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "Campaign Performance" };

const CampaignPerformancePage = async () => {
	const { workspaceId } = await requireSettingsAccess();
	const [campaigns, conversations] = await Promise.all([
		listCampaigns(workspaceId),
		listConversations(200, 0, workspaceId),
	]);

	const campaignPerformance = computeCampaignPerformance(
		campaigns,
		conversations,
	);

	return (
		<AppShell
			breadcrumbs={[
				{ label: "Campaigns", href: "/campaigns" },
				{ label: "Performance" },
			]}
			description="Delivery and response-rate benchmarks across every campaign run."
			title="Campaign Performance"
		>
			<CampaignPerformanceTab data={campaignPerformance} />
		</AppShell>
	);
};

export default CampaignPerformancePage;
