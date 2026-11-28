import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { UserSettingsForm } from "@/components/user-settings/user-settings-form";
import {
	getRequestAuth,
	getRequestOperatorAccess,
	getRequestUserSettingsProfile,
	preloadAppShellForPage,
} from "@/lib/request-scope";

export const metadata: Metadata = { title: "User settings" };

const UserSettingsPage = async () => {
	// BORD-1097: auth, access and the profile come from the request memo, so
	// AppShell reuses them; AppShell's build/environment need no query.
	const authState = await getRequestAuth();
	if (!authState.userId) {
		redirect("/sign-in" as Route);
	}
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
	const shellInput = {
		workspaceId: access.workspace.id,
		userId: authState.userId,
		email: authState.user?.email ?? null,
	};
	preloadAppShellForPage(shellInput);
	const profile = await getRequestUserSettingsProfile(shellInput);
	return (
		<AppShell
			description="Manage your operator profile, language, inbox defaults, and account security."
			title="User settings"
		>
			<UserSettingsForm initialProfile={profile} />
		</AppShell>
	);
};

export default UserSettingsPage;
