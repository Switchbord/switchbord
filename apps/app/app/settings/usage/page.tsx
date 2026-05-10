import { getMetaUsage, getMetaUsageCampaigns } from "@repo/database";
import { MetaUsagePanel } from "@/components/meta-usage-panel";
import { requireOperationsAccess } from "@/lib/settings-auth";

export default async function SettingsUsagePage() {
	const { workspaceId } = await requireOperationsAccess();
	const [
		overview7d,
		overview30d,
		overviewMtd,
		campaigns7d,
		campaigns30d,
		campaignsMtd,
	] = await Promise.all([
		getMetaUsage(workspaceId, { window: "7d" }),
		getMetaUsage(workspaceId, { window: "30d" }),
		getMetaUsage(workspaceId, { window: "mtd" }),
		getMetaUsageCampaigns(workspaceId, { window: "7d" }),
		getMetaUsageCampaigns(workspaceId, { window: "30d" }),
		getMetaUsageCampaigns(workspaceId, { window: "mtd" }),
	]);

	return (
		<MetaUsagePanel
			campaignsByWindow={{
				"7d": campaigns7d,
				"30d": campaigns30d,
				mtd: campaignsMtd,
			}}
			overviews={{
				"7d": overview7d,
				"30d": overview30d,
				mtd: overviewMtd,
			}}
		/>
	);
}
