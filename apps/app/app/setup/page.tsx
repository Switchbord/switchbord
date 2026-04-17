import { auth } from "@repo/auth/server";
import {
	getRuntimeStatus,
	getSettingsOverview,
	resolveCallerWorkspace,
} from "@repo/database";
import type { Route } from "next";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { SetupWizard } from "@/components/setup-wizard";

const SetupPage = async () => {
	const authState = await auth();
	if (!authState.userId) redirect("/sign-in" as Route);

	// SECURITY (BORD-152): resolveCallerWorkspace MUST succeed before we
	// call getSettingsOverview. Never pass an unresolved workspace id to a
	// workspace-scoped query — the adapter no longer has an env-based
	// fallback, and any undefined id would throw. If the caller has no
	// workspace yet, redirect into the workspace-creation flow.
	const ws = await resolveCallerWorkspace(authState.userId).catch(() => null);
	if (!ws) {
		redirect("/create-workspace" as Route);
	}

	const [runtimeStatus, settingsOverview] = await Promise.all([
		getRuntimeStatus(),
		getSettingsOverview(ws.id),
	]);

	// If channel is already configured, redirect to settings
	if (
		settingsOverview.channel.phoneNumberId &&
		settingsOverview.channel.wabaId
	) {
		redirect("/settings/channel" as Route);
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
