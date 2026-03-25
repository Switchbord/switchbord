import { auth } from "@repo/auth/server";
import {
	getSettingsOverview,
	resolveOperatorWorkspaceAccess,
} from "@repo/database";
import type { Route } from "next";
import { redirect } from "next/navigation";

const Page = async () => {
	const authState = await auth();

	if (authState.userId) {
		const access = await resolveOperatorWorkspaceAccess({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		});

		if (access.status !== "active") {
			redirect("/pending-access" as Route);
		}
	}

	const settingsOverview = await getSettingsOverview();

	redirect(
		(settingsOverview.onboarding.complete ? "/inbox" : "/setup") as Route,
	);
};

export default Page;
