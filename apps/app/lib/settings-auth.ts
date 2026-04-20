import { auth } from "@repo/auth/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const allowedSettingsRoles = new Set([
	"owner",
	"admin",
	"billing",
	"user",
	"member",
]);
const allowedAccessManagementRoles = new Set(["owner", "admin"]);
const allowedBillingRoles = new Set(["owner", "billing"]);

const requireAuthorizedRole = async (allowedRoles: ReadonlySet<string>) => {
	const authState = await auth();

	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status !== "active" || !access.workspace?.id) {
		throw new Error("forbidden");
	}

	const role = access.role;

	if (!role || !allowedRoles.has(role)) {
		throw new Error("forbidden");
	}

	return {
		role,
		userId: authState.userId,
		workspaceId: access.workspace.id,
	};
};

export const requireSettingsAccess = async () => {
	return requireAuthorizedRole(allowedSettingsRoles);
};

export const requireAccessManagementAccess = async () =>
	requireAuthorizedRole(allowedAccessManagementRoles);

export const requireBillingAccess = async () =>
	requireAuthorizedRole(allowedBillingRoles);
