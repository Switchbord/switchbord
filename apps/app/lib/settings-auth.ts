import { auth } from "@repo/auth/server";
import {
	getWorkspaceRole,
	resolveOperatorWorkspaceAccess,
} from "@repo/database";

const allowedSettingsRoles = new Set(["owner", "admin", "developer"]);
const allowedAccessManagementRoles = new Set(["owner", "admin"]);

const requireAuthorizedRole = async (allowedRoles: ReadonlySet<string>) => {
	const authState = await auth();

	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await resolveOperatorWorkspaceAccess({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status !== "active") {
		throw new Error("forbidden");
	}

	const role = await getWorkspaceRole(authState.userId);

	if (!role || !allowedRoles.has(role)) {
		throw new Error("forbidden");
	}

	return {
		role,
		userId: authState.userId,
	};
};

export const requireSettingsAccess = async () => {
	return requireAuthorizedRole(allowedSettingsRoles);
};

export const requireAccessManagementAccess = async () =>
	requireAuthorizedRole(allowedAccessManagementRoles);
