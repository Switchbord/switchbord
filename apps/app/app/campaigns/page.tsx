import { listCampaigns } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { CampaignsWorkspace } from "@/components/campaigns-workspace";

export const metadata: Metadata = { title: "Campaigns" };

const CampaignsPage = async () => {
	const campaigns = await listCampaigns();

	return (
		<AppShell
			description="Campaign snapshots, queue-safe scheduling, and throughput-aware execution."
			title="Campaigns"
		>
			<CampaignsWorkspace initialCampaigns={campaigns} />
		</AppShell>
	);
};

export default CampaignsPage;
