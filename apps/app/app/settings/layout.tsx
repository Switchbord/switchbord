import { auth } from "@repo/auth/server";
import { getRuntimeStatus, getSettingsOverview } from "@repo/database";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { SettingsContextPublisher } from "@/components/margaret-context-publishers";
import { SettingsOverviewProvider } from "@/components/settings-context";
import { SettingsLayout } from "@/components/settings-layout";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";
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
	const t = await getTranslations("settings.layout");
	const authState = await auth();
	if (!authState.userId) redirect("/sign-in" as never);
	const access = await resolveOperatorWorkspaceAccessForRequest({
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
	const [runtimeStatus, settingsOverview] = await Promise.all([
		getRuntimeStatus(access.workspace.id),
		getSettingsOverview(access.workspace.id),
	]);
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
