import { auth } from "@repo/auth/server";
import {
	getRuntimeStatus,
	getSettingsOverview,
	resolveCallerWorkspace,
} from "@repo/database";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { SetupWizard } from "@/components/setup-wizard";

const SetupPage = async () => {
	const authState = await auth();
	if (!authState.userId) redirect("/sign-in" as never);
	const ws = await resolveCallerWorkspace(authState.userId).catch(() => null);
	const [runtimeStatus, settingsOverview] = await Promise.all([
		getRuntimeStatus(),
		getSettingsOverview(ws?.id),
	]);

	// If channel is already configured, redirect to settings
	if (
		settingsOverview.channel.phoneNumberId &&
		settingsOverview.channel.wabaId
	) {
		redirect("/settings/channel" as never);
	}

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
