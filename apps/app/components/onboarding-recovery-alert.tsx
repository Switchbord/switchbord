import {
	Alert,
	AlertDescription,
	AlertTitle,
} from "@repo/design-system/components/ui/alert";
import type { Route } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { shouldShowGettingStartedFlow } from "@/lib/onboarding-access";
import {
	getRequestAuth,
	getRequestOperatorAccess,
	getRequestSettingsOverview,
} from "@/lib/request-scope";

/**
 * BORD-194 — if the current user started the welcome wizard but never
 * completed it, surface a dismissible reminder that links back to /welcome.
 *
 * "Dismissible" here is page-scoped: rendering this component on each shell
 * mount means it reappears after refresh until `welcome_completed` is in
 * onboarding_events.
 *
 * Rendered inside AppShell: auth, access and the settings overview come from
 * the request memo AppShell has already filled, so this costs no new reads.
 */
export const OnboardingRecoveryAlert = async () => {
	const authState = await getRequestAuth();
	if (!authState.userId) return null;

	const access = await getRequestOperatorAccess({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});
	if (access.status !== "active" || !access.workspace) return null;

	const overview = await getRequestSettingsOverview(access.workspace.id).catch(
		() => null,
	);
	if (!overview) return null;
	if (
		!shouldShowGettingStartedFlow({
			role: access.role,
			onboardingComplete: overview.onboarding.complete,
			checklist: overview.onboarding.checklist,
		})
	) {
		return null;
	}

	const t = await getTranslations();

	return (
		<div className="mx-auto w-full max-w-[1600px] px-6 pt-6">
			<Alert>
				<AlertTitle>{t("onboarding.finishSetup")}</AlertTitle>
				<AlertDescription>
					{t("onboarding.resumePrompt")}{" "}
					<Link
						className="font-medium underline"
						href={"/settings/getting-started" as Route}
					>
						{t("onboarding.resumeOnboarding")}
					</Link>
					.
				</AlertDescription>
			</Alert>
		</div>
	);
};
