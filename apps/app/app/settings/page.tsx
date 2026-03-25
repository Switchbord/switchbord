import { getRuntimeStatus, getSettingsOverview } from "@repo/database";
import { AppShell } from "@/components/app-shell";
import { SettingsAdmin } from "@/components/settings-admin";

const SettingsPage = async () => {
	const [runtimeStatus, settingsOverview] = await Promise.all([
		getRuntimeStatus(),
		getSettingsOverview(),
	]);

	return (
		<AppShell
			description="Runtime ownership, customer-data policy, billing metadata, and developer-facing platform controls."
			runtimeStatus={runtimeStatus}
			workspaceContext={settingsOverview.workspace}
			title="Settings"
		>
			<SettingsAdmin initialOverview={settingsOverview} />
		</AppShell>
	);
};

export default SettingsPage;
