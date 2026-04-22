import { getCampaignComparisonV2 } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { CampaignComparison } from "@/components/campaign-comparison";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "Compare Campaigns" };

const CampaignsComparePage = async () => {
	const { workspaceId } = await requireSettingsAccess();
	const comparisonRows = await getCampaignComparisonV2(workspaceId);

	return (
		<AppShell
			breadcrumbs={[
				{ label: "Campaigns", href: "/campaigns" },
				{ label: "Compare" },
			]}
			description="Side-by-side benchmarking of campaigns in this workspace."
			title="Compare Campaigns"
		>
			<CampaignComparison rows={comparisonRows} />
		</AppShell>
	);
};

export default CampaignsComparePage;
