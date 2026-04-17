import { auth } from "@repo/auth/server";
import {
	getRuntimeStatus,
	getSettingsOverview,
	resolveCallerWorkspace,
	resolveOperatorWorkspaceAccess,
} from "@repo/database";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { SettingsOverviewProvider } from "@/components/settings-context";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsLayout({
	children,
}: {
	children: React.ReactNode;
}) {
	const authState = await auth();
	if (!authState.userId) redirect("/sign-in" as never);
	// SECURITY (BORD-152): require resolved workspace before any scoped query.
	const ws = await resolveCallerWorkspace(authState.userId).catch(() => null);
	if (!ws) redirect("/create-workspace" as never);
	const [runtimeStatus, settingsOverview, currentRole] = await Promise.all([
		getRuntimeStatus(),
		getSettingsOverview(ws.id),
		resolveOperatorWorkspaceAccess({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		}).then((a) => (a.status === "active" ? (a.role ?? null) : null)),
	]);

	return (
		<AppShell
			breadcrumbs={[{ label: "Settings" }]}
			description="Workspace configuration, integrations, and platform controls."
			runtimeStatus={runtimeStatus}
			workspaceContext={settingsOverview.workspace}
			title="Settings"
		>
			<SettingsOverviewProvider
				overview={settingsOverview}
				currentRole={currentRole}
				runtimeProviderApiVersion={runtimeStatus.providerApiVersion}
			>
				{children}
			</SettingsOverviewProvider>
		</AppShell>
	);
}
