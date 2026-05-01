import { listCampaigns, listTags, listTemplates } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { CampaignsWorkspace } from "@/components/campaigns-workspace";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "Campaigns" };

const CampaignsPage = async () => {
	const { role, workspaceId } = await requireSettingsAccess();
	const [campaigns, templates, tags] = await Promise.all([
		listCampaigns(workspaceId),
		listTemplates(200, 0, workspaceId),
		listTags(workspaceId),
	]);

	return (
		<AppShell
			description="Campaign snapshots, queue-safe scheduling, and throughput-aware execution."
			title="Campaigns"
		>
			<CampaignsWorkspace
				initialCampaigns={campaigns}
				templates={templates}
				tags={tags}
				currentRole={role}
			/>
		</AppShell>
	);
};

export default CampaignsPage;
