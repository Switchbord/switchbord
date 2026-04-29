import { auth } from "@repo/auth/server";
import { getSettingsOverview } from "@repo/database";
import type { Route } from "next";
import { redirect } from "next/navigation";
import { shouldShowGettingStartedFlow } from "@/lib/onboarding-access";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const isRedirectError = (error: unknown) =>
	error &&
	typeof error === "object" &&
	"digest" in error &&
	typeof (error as { digest?: unknown }).digest === "string" &&
	((error as { digest: string }).digest.startsWith("NEXT_REDIRECT") ||
		(error as { digest: string }).digest.startsWith("NEXT_NOT_FOUND"));

const Page = async () => {
	console.log("[root-page] entry");
	try {
		const authState = await auth();
		console.log("[root-page] auth ok userId=", authState.userId ?? "none");

		if (!authState.userId) {
			redirect("/sign-in" as Route);
		}

		const access = await resolveOperatorWorkspaceAccessForRequest({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		});
		console.log(
			"[root-page] access status=",
			access.status,
			"role=",
			access.role,
		);

		if (access.status === "no_workspace") {
			redirect("/create-workspace" as Route);
		}

		if (access.status !== "active" || !access.workspace) {
			redirect("/pending-access?reason=pending" as Route);
		}

		const settingsOverview = await getSettingsOverview(access.workspace.id);
		console.log(
			"[root-page] overview ok complete=",
			settingsOverview.onboarding.complete,
		);
		const showGettingStarted = shouldShowGettingStartedFlow({
			role: access.role,
			onboardingComplete: settingsOverview.onboarding.complete,
			checklist: settingsOverview.onboarding.checklist,
		});
		console.log(
			"[root-page] about to redirect showGettingStarted=",
			showGettingStarted,
		);
		redirect((showGettingStarted ? "/setup" : "/inbox") as Route);
	} catch (error) {
		if (isRedirectError(error)) {
			throw error;
		}
		console.error("[root-page] pre-redirect failure:", {
			message: error instanceof Error ? error.message : String(error),
			stack: error instanceof Error ? error.stack : undefined,
			name: error instanceof Error ? error.name : undefined,
			ctor: error?.constructor?.name,
			json: (() => {
				try {
					return JSON.stringify(error);
				} catch {
					return "<uns>";
				}
			})(),
		});
		throw error;
	}
};

export default Page;
