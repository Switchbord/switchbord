import { auth } from "@repo/auth/server";
import {
	getRuntimeStatus,
	getSettingsOverview,
	getWorkspaceRole,
} from "@repo/database";
import { AppShell } from "@/components/app-shell";
import { SettingsAdmin } from "@/components/settings-admin";

const SettingsPage = async () => {
	const authState = await auth();
	const [runtimeStatus, settingsOverview, currentRole] = await Promise.all([
		getRuntimeStatus(),
		getSettingsOverview(),
		authState.userId
			? getWorkspaceRole(authState.userId)
			: Promise.resolve(null),
	]);

	return (
		<AppShell
			description="Runtime ownership, customer-data policy, billing metadata, and developer-facing platform controls."
			runtimeStatus={runtimeStatus}
			workspaceContext={settingsOverview.workspace}
			title="Settings"
		>
			<SettingsAdmin
				currentRole={currentRole}
				initialOverview={settingsOverview}
			/>
		</AppShell>
	);
};

export default SettingsPage;
