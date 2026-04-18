import { auth } from "@repo/auth/server";
import { getUsageStats } from "@repo/database";
import { redirect } from "next/navigation";
import { UsagePanel } from "@/components/usage-panel";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

export default async function SettingsUsagePage() {
	const authState = await auth();
	if (!authState.userId) redirect("/sign-in" as never);
	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});
	if (access.status === "no_workspace") redirect("/create-workspace" as never);
	if (access.status !== "active" || !access.workspace) {
		redirect("/pending-access?reason=pending" as never);
	}
	const usageStats = await getUsageStats(access.workspace.id);

	return <UsagePanel stats={usageStats} />;
}
