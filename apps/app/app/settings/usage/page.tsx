import { auth } from "@repo/auth/server";
import { getUsageStats, resolveCallerWorkspace } from "@repo/database";
import { redirect } from "next/navigation";
import { UsagePanel } from "@/components/usage-panel";

export default async function SettingsUsagePage() {
	const authState = await auth();
	if (!authState.userId) redirect("/sign-in" as never);
	const ws = await resolveCallerWorkspace(authState.userId).catch(() => null);
	const usageStats = await getUsageStats(ws?.id);

	return <UsagePanel stats={usageStats} />;
}
