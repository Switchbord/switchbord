import { auth } from "@repo/auth/server";
import {
	createAdminClient,
	getRuntimeStatus,
	resolveCallerWorkspace,
} from "@repo/database";
import type { Route } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { AppShell } from "@/components/app-shell";
import { OnboardingPathChooser } from "./onboarding-path-chooser";

const WelcomePage = async () => {
	const authState = await auth();
	if (!authState.userId) redirect("/sign-in" as Route);

	const workspace = await resolveCallerWorkspace(authState.userId).catch(
		() => null,
	);

	if (!workspace) {
		redirect("/create-workspace" as Route);
	}

	const admin = createAdminClient();
	const completionResult = await (
		admin as unknown as {
			from: (t: string) => {
				select: (cols: string) => {
					eq: (
						c: string,
						v: string,
					) => {
						eq: (
							c: string,
							v: string,
						) => {
							limit: (n: number) => Promise<{
								data: { step_name: string }[] | null;
							}>;
						};
					};
				};
			};
		}
	)
		.from("onboarding_events")
		.select("step_name")
		.eq("workspace_id", workspace.id)
		.eq("step_name", "welcome_completed")
		.limit(1);

	if (completionResult.data && completionResult.data.length > 0) {
		redirect("/inbox" as Route);
	}

	const t = await getTranslations("welcome.page");
	const runtimeStatus = await getRuntimeStatus(workspace.id);

	// Webhook URL — always use the API subdomain, never the marketing/web URL.
	// Include the workspace ID for multi-tenant routing (?w=WORKSPACE_ID).
	const apiBase = (
		process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:3002"
	).replace(/\/$/, "");
	const webhookUrl = `${apiBase}/webhooks/meta?w=${workspace.id}`;
	const demoMode = process.env.SWITCHBORD_DEMO_MODE === "1";

	return (
		<AppShell
			breadcrumbs={[{ label: t("breadcrumb") }]}
			description={t("description")}
			runtimeStatus={runtimeStatus}
			title={t("title")}
		>
			<OnboardingPathChooser
				demoMode={demoMode}
				webhookUrl={webhookUrl}
				workspaceId={workspace.id}
			/>
		</AppShell>
	);
};

export default WelcomePage;
