import { auth } from "@repo/auth/server";
import { getRuntimeStatus, getSettingsOverview } from "@repo/database";
import { Button } from "@repo/design-system/components/ui/button";
import type { Route } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { shouldShowGettingStartedFlow } from "@/lib/onboarding-access";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";
import { WelcomeWizard } from "../../welcome/welcome-wizard";

const GettingStartedPage = async () => {
	const authState = await auth();
	if (!authState.userId) redirect("/sign-in" as Route);

	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status === "no_workspace") {
		redirect("/create-workspace" as Route);
	}

	if (access.status !== "active" || !access.workspace) {
		redirect("/pending-access?reason=pending" as Route);
	}

	const settingsOverview = await getSettingsOverview(access.workspace.id);
	const shouldShowFlow = shouldShowGettingStartedFlow({
		role: access.role,
		onboardingComplete: settingsOverview.onboarding.complete,
		checklist: settingsOverview.onboarding.checklist,
	});
	if (!shouldShowFlow) {
		redirect("/inbox" as Route);
	}

	const t = await getTranslations("gettingStarted");
	const runtimeStatus = await getRuntimeStatus(access.workspace.id);

	// Webhook URL — always use the API subdomain, never the marketing/web URL.
	// Include the workspace ID for multi-tenant routing (?w=WORKSPACE_ID).
	const apiBase = (
		process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3002"
	).replace(/\/$/, "");
	const webhookUrl = `${apiBase}/webhooks/meta?w=${access.workspace.id}`;
	const demoMode = process.env.SWITCHBORD_DEMO_MODE === "1";

	return (
		<AppShell
			breadcrumbs={[
				{ label: t("breadcrumbs.settings"), href: "/settings" as Route },
				{ label: t("breadcrumbs.current") },
			]}
			actions={
				<Button asChild variant="outline">
					<Link href={"/inbox" as Route}>{t("actions.goToInbox")}</Link>
				</Button>
			}
			description={t("description")}
			runtimeStatus={runtimeStatus}
			title={t("title")}
		>
			<WelcomeWizard
				demoMode={demoMode}
				webhookUrl={webhookUrl}
				workspaceId={access.workspace.id}
			/>
		</AppShell>
	);
};

export default GettingStartedPage;
