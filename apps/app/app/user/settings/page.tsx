import { auth } from "@repo/auth/server";
import { getRuntimeStatus, getUserSettingsProfile } from "@repo/database";
import type { Metadata, Route } from "next";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { UserSettingsForm } from "@/components/user-settings/user-settings-form";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

export const metadata: Metadata = { title: "User settings" };

const UserSettingsPage = async () => {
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
	const [runtimeStatus, profile] = await Promise.all([
		getRuntimeStatus(access.workspace.id),
		getUserSettingsProfile({
			workspaceId: access.workspace.id,
			userId: authState.userId,
			email: authState.user?.email ?? null,
		}),
	]);
	return (
		<AppShell
			description="Manage your operator profile, language, inbox defaults, and account security."
			runtimeStatus={runtimeStatus}
			title="User settings"
		>
			<UserSettingsForm initialProfile={profile} />
		</AppShell>
	);
};

export default UserSettingsPage;
