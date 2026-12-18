import { listCampaigns, listTags } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { CampaignsWorkspace } from "@/components/campaigns-workspace";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "Campaigns" };

const CampaignsPage = async () => {
	const { role, workspaceId } = await requireSettingsAccess();
	const [campaigns, tags] = await Promise.all([
		listCampaigns(workspaceId),
		listTags(workspaceId),
	]);

	return (
		<AppShell
			description="Prepare a draft, check the audience, and review delivery."
			title="Campaigns"
		>
			<CampaignsWorkspace
				initialCampaigns={campaigns}
				tags={tags}
				currentRole={role}
			/>
		</AppShell>
	);
};

export default CampaignsPage;
