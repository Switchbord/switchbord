import { listCampaigns } from "@repo/database";
import { AppShell } from "@/components/app-shell";
import { CampaignsWorkspace } from "@/components/campaigns-workspace";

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
