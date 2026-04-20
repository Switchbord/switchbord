import { auth } from "@repo/auth/server";
import {
	createAdminClient,
	getRuntimeStatus,
	resolveCallerWorkspace,
} from "@repo/database";
import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { WelcomeWizard } from "./welcome-wizard";

export const metadata: Metadata = { title: "Get started" };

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
			breadcrumbs={[{ label: "Welcome" }]}
			description="Get from zero to a delivered hello_world message in under five minutes."
			runtimeStatus={runtimeStatus}
			title="Welcome"
		>
			<WelcomeWizard
				demoMode={demoMode}
				webhookUrl={webhookUrl}
				workspaceId={workspace.id}
			/>
		</AppShell>
	);
};

export default WelcomePage;
