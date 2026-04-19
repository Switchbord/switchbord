import { auth } from "@repo/auth/server";
import { createAdminClient, resolveCallerWorkspace } from "@repo/database";
import {
	Alert,
	AlertDescription,
	AlertTitle,
} from "@repo/design-system/components/ui/alert";
import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

/**
 * BORD-194 — if the current user started the welcome wizard but never
 * completed it, surface a dismissible reminder that links back to /welcome.
 *
 * "Dismissible" here is page-scoped: rendering this component on each shell
 * mount means it reappears after refresh until `welcome_completed` is in
 * onboarding_events.
 */
export const OnboardingRecoveryAlert = async () => {
	const authState = await auth();
	if (!authState.userId) return null;

	const workspace = await resolveCallerWorkspace(authState.userId).catch(
		() => null,
	);
	if (!workspace) return null;

	const admin = createAdminClient();
	const result = await (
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
						) => Promise<{ data: { step_name: string }[] | null }>;
					};
				};
			};
		}
	)
		.from("onboarding_events")
		.select("step_name")
		.eq("workspace_id", workspace.id)
		.eq("user_id", authState.userId);

	const rows = result.data ?? [];
	if (rows.length === 0) return null;
	if (rows.some((r) => r.step_name === "welcome_completed")) return null;

	const t = await getTranslations();

	return (
		<div className="mx-auto w-full max-w-[1600px] px-6 pt-6">
			<Alert>
				<AlertTitle>{t("onboarding.finishSetup")}</AlertTitle>
				<AlertDescription>
					{t("onboarding.resumePrompt")}{" "}
					<Link className="font-medium underline" href={"/welcome" as Route}>
						{t("onboarding.resumeOnboarding")}
					</Link>
					.
				</AlertDescription>
			</Alert>
		</div>
	);
};
