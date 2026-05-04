import { listCampaigns } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { CampaignPerformanceTab } from "@/components/campaign-performance-tab";
import { computeCampaignPerformance } from "@/lib/performance-data";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "Campaign Performance" };

const CampaignPerformancePage = async () => {
	const { workspaceId } = await requireSettingsAccess();
	const campaigns = await listCampaigns(workspaceId);

	const campaignPerformance = computeCampaignPerformance(campaigns);

	return (
		<AppShell
			breadcrumbs={[
				{ label: "Campaigns", href: "/campaigns" },
				{ label: "Performance" },
			]}
			description="Delivery and WhatsApp provider read-rate benchmarks across every campaign run."
			title="Campaign Performance"
		>
			<CampaignPerformanceTab data={campaignPerformance} />
		</AppShell>
	);
};

export default CampaignPerformancePage;
