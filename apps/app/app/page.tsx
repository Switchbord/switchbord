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

	// TEMPORARY DIAGNOSTIC (BORD-root-500): wrap the pre-redirect calls in a
	// try/catch so the underlying error shows up in production runtime logs
	// (instead of only the redacted digest). Removing this once the root 500
	// is understood.
	try {
		const settingsOverview = await getSettingsOverview(access.workspace.id);
		const showGettingStarted = shouldShowGettingStartedFlow({
			role: access.role,
			onboardingComplete: settingsOverview.onboarding.complete,
			checklist: settingsOverview.onboarding.checklist,
		});
		redirect((showGettingStarted ? "/setup" : "/inbox") as Route);
	} catch (error) {
		// Next.js redirect() throws NEXT_REDIRECT; let that propagate.
		if (
			error &&
			typeof error === "object" &&
			"digest" in error &&
			typeof (error as { digest?: unknown }).digest === "string" &&
			((error as { digest: string }).digest.startsWith("NEXT_REDIRECT") ||
				(error as { digest: string }).digest.startsWith("NEXT_NOT_FOUND"))
		) {
			throw error;
		}
		console.error("[root-page] pre-redirect failure:", {
			workspaceId: access.workspace?.id,
			userId: authState.userId,
			message: error instanceof Error ? error.message : String(error),
			stack: error instanceof Error ? error.stack : undefined,
			name: error instanceof Error ? error.name : undefined,
		});
		throw error;
	}
};

export default Page;
