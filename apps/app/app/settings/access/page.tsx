import { auth } from "@repo/auth/server";
import {
	getSettingsOverview,
	resolveCallerWorkspace,
	resolveOperatorWorkspaceAccess,
} from "@repo/database";
import { redirect } from "next/navigation";
import { AccessManagementPanel } from "@/components/access-management-panel";

export default async function SettingsAccessPage() {
	const authState = await auth();
	if (!authState.userId) redirect("/sign-in" as never);
	// SECURITY (BORD-152): hard-require workspace resolution before any
	// workspace-scoped query. Never fall through to an undefined workspaceId.
	const ws = await resolveCallerWorkspace(authState.userId).catch(() => null);
	if (!ws) redirect("/create-workspace" as never);
	const [settingsOverview, accessResult] = await Promise.all([
		getSettingsOverview(ws.id),
		resolveOperatorWorkspaceAccess({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		}),
	]);
	const currentRole =
		accessResult.status === "active" ? (accessResult.role ?? null) : null;
	const canManageAccess = currentRole === "owner" || currentRole === "admin";

	if (!canManageAccess) {
		redirect("/settings/general" as never);
	}

	return (
		<AccessManagementPanel
			onOverviewChange={() => {}}
			overview={settingsOverview}
		/>
	);
}
