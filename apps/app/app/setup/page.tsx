import { getRuntimeStatus, getSettingsOverview } from "@repo/database";
import { AppShell } from "@/components/app-shell";
import { SetupWizard } from "@/components/setup-wizard";

const SetupPage = async () => {
	const [runtimeStatus, settingsOverview] = await Promise.all([
		getRuntimeStatus(),
		getSettingsOverview(),
	]);

	return (
		<AppShell
			breadcrumbs={[
				{ label: "Settings", href: "/settings" },
				{ label: "Setup" },
			]}
			description="Connect the workspace to Meta, store provider credentials safely, and validate the runtime before routing traffic."
			runtimeStatus={runtimeStatus}
			workspaceContext={settingsOverview.workspace}
			title="Setup"
		>
			<SetupWizard initialOverview={settingsOverview} />
		</AppShell>
	);
};

export default SetupPage;
