import { auth } from "@repo/auth/server";
import {
	getRuntimeStatus,
	getSettingsOverview,
	getUsageStats,
	resolveCallerWorkspace,
	resolveOperatorWorkspaceAccess,
} from "@repo/database";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { SettingsAdmin } from "@/components/settings-admin";

const SettingsPage = async () => {
	const authState = await auth();
	if (!authState.userId) redirect("/sign-in" as never);
	const ws = await resolveCallerWorkspace(authState.userId).catch(() => null);
	const [runtimeStatus, settingsOverview, usageStats, currentRole] =
		await Promise.all([
			getRuntimeStatus(),
			getSettingsOverview(ws?.id),
			getUsageStats(ws?.id),
			resolveOperatorWorkspaceAccess({
				userId: authState.userId,
				email: authState.user?.email,
				emailConfirmed: Boolean(authState.user?.email_confirmed_at),
			}).then((access) =>
				access.status === "active" ? (access.role ?? null) : null,
			),
		]);

	return (
		<AppShell
			breadcrumbs={[{ label: "Settings" }]}
			description="Runtime ownership, customer-data policy, billing metadata, and developer-facing platform controls."
			runtimeStatus={runtimeStatus}
			workspaceContext={settingsOverview.workspace}
			title="Settings"
		>
			<SettingsAdmin
				currentRole={currentRole}
				initialOverview={settingsOverview}
				runtimeProviderApiVersion={runtimeStatus.providerApiVersion}
				usageStats={usageStats}
			/>
		</AppShell>
	);
};

export default SettingsPage;
