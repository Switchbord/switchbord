import { auth } from "@repo/auth/server";
import { getSettingsOverview } from "@repo/database";
import type { Route } from "next";
import { redirect } from "next/navigation";
import { shouldShowGettingStartedFlow } from "@/lib/onboarding-access";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const Page = async () => {
	const authState = await auth();

	if (!authState.userId) {
		redirect("/sign-in" as Route);
	}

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
	const showGettingStarted = shouldShowGettingStartedFlow({
		role: access.role,
		onboardingComplete: settingsOverview.onboarding.complete,
		checklist: settingsOverview.onboarding.checklist,
	});

	redirect((showGettingStarted ? "/setup" : "/inbox") as Route);
};

export default Page;
