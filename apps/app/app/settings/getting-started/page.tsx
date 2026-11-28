import { Button } from "@repo/design-system/components/ui/button";
import type { Route } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { shouldShowGettingStartedFlow } from "@/lib/onboarding-access";
import {
	getRequestAuth,
	getRequestFreshSettingsOverview,
	getRequestOperatorAccess,
} from "@/lib/request-scope";
import { WelcomeWizard } from "../../welcome/welcome-wizard";

/**
 * Rendered inside the /settings layout, which already provides AppShell (with
 * Settings › Getting started breadcrumbs). Auth, access and the settings
 * overview come from the request memo the layout fills (BORD-1097).
 */
const GettingStartedPage = async () => {
	const [authState, t] = await Promise.all([
		getRequestAuth(),
		getTranslations("gettingStarted"),
	]);
	if (!authState.userId) redirect("/sign-in" as Route);

	const access = await getRequestOperatorAccess({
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

	const settingsOverview = await getRequestFreshSettingsOverview(
		access.workspace.id,
	);
	const shouldShowFlow = shouldShowGettingStartedFlow({
		role: access.role,
		onboardingComplete: settingsOverview.onboarding.complete,
		checklist: settingsOverview.onboarding.checklist,
	});
	if (!shouldShowFlow) {
		redirect("/inbox" as Route);
	}

	// Webhook URL — always use the API subdomain, never the marketing/web URL.
	// Include the workspace ID for multi-tenant routing (?w=WORKSPACE_ID).
	const apiBase = (
		process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3002"
	).replace(/\/$/, "");
	const webhookUrl = `${apiBase}/webhooks/meta?w=${access.workspace.id}`;
	const demoMode = process.env.SWITCHBORD_DEMO_MODE === "1";

	return (
		<div className="flex w-full min-w-0 flex-col gap-6">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="space-y-1">
					<h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
					<p className="text-sm text-muted-foreground">{t("description")}</p>
				</div>
				<Button asChild variant="outline">
					<Link href={"/inbox" as Route}>{t("actions.goToInbox")}</Link>
				</Button>
			</div>
			<WelcomeWizard
				demoMode={demoMode}
				webhookUrl={webhookUrl}
				workspaceId={access.workspace.id}
			/>
		</div>
	);
};

export default GettingStartedPage;
