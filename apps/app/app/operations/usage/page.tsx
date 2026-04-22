import { getUsageStats } from "@repo/database";
import { AppShell } from "@/components/app-shell";
import { UsagePanel } from "@/components/usage-panel";
import { deriveBreadcrumbs } from "@/lib/derive-breadcrumbs";
import { requireSettingsAccess } from "@/lib/settings-auth";

export default async function OperationsUsagePage() {
	const { workspaceId } = await requireSettingsAccess();
	const usageStats = await getUsageStats(workspaceId);

	return (
		<AppShell
			breadcrumbs={deriveBreadcrumbs("/operations/usage")}
			description="Monitor your workspace usage and consumption metrics."
			title="Usage"
		>
			<UsagePanel stats={usageStats} />
		</AppShell>
	);
}
