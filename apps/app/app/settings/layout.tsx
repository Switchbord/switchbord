import { getRuntimeIdentity } from "@repo/database";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { SettingsContextPublisher } from "@/components/margaret-context-publishers";
import { SettingsOverviewProvider } from "@/components/settings-context";
import { SettingsLayout } from "@/components/settings-layout";
import {
	getRequestAuth,
	getRequestFreshSettingsOverview,
	getRequestOperatorAccess,
	preloadAppShellData,
} from "@/lib/request-scope";
import { hasAnyWorkspaceFeatureAccess } from "@/lib/workspace-role-access";

export const generateMetadata = async (): Promise<Metadata> => {
	const t = await getTranslations("settings.layout");

	return { title: t("title") };
};

export default async function SettingsLayoutRoute({
	children,
}: {
	children: React.ReactNode;
}) {
	// BORD-1097: auth, access and the settings overview come from the request
	// memo, so AppShell, OnboardingRecoveryAlert and the settings page under
	// this layout reuse them instead of loading each again. The overview is
	// never served from the inbox TTL cache here (a save shows on next render).
	const [t, authState] = await Promise.all([
		getTranslations("settings.layout"),
		getRequestAuth(),
	]);
	if (!authState.userId) redirect("/sign-in" as never);
	const access = await getRequestOperatorAccess({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		userMetadata: authState.user?.user_metadata as Record<string, unknown>,
	});
	if (access.status === "no_workspace") {
		redirect("/create-workspace" as never);
	}
	if (access.status !== "active" || !access.workspace) {
		redirect("/pending-access?reason=pending" as never);
	}
	// AppShell's profile and memberships reads overlap the overview read.
	preloadAppShellData({
		workspaceId: access.workspace.id,
		userId: authState.userId,
		email: authState.user?.email ?? null,
	});
	const settingsOverview = await getRequestFreshSettingsOverview(
		access.workspace.id,
	);
	// Build, environment and provider API version come from env: no
	// workspace lookup or count=exact queries (getRuntimeStatus).
	const runtimeStatus = getRuntimeIdentity();
	const currentRole = access.role ?? null;
	const currentUserId = authState.userId ?? null;
	const canViewSettings = hasAnyWorkspaceFeatureAccess(currentRole, [
		"workspaceSettings",
		"channelConfig",
		"templateManagement",
		"aiProviderConfig",
		"developerConfig",
		"apiKeys",
		"customerData",
		"billing",
		"accessManagement",
	]);
	if (!canViewSettings) {
		redirect("/inbox" as never);
	}

	return (
		<AppShell
			breadcrumbs="auto"
			description={t("description")}
			runtimeStatus={runtimeStatus}
			workspaceContext={settingsOverview.workspace}
			title={t("title")}
		>
			<SettingsOverviewProvider
				currentRole={currentRole}
				currentUserId={currentUserId}
				overview={settingsOverview}
				runtimeProviderApiVersion={runtimeStatus.providerApiVersion}
			>
				<SettingsContextPublisher />
				<SettingsLayout>{children}</SettingsLayout>
			</SettingsOverviewProvider>
		</AppShell>
	);
}
