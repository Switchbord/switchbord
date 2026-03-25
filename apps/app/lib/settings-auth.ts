import { auth } from "@repo/auth/server";
import {
	ensureOperatorWorkspaceMembership,
	getWorkspaceRole,
} from "@repo/database";

const allowedSettingsRoles = new Set(["owner", "admin", "developer"]);

export const requireSettingsAccess = async () => {
	const authState = await auth();

	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	await ensureOperatorWorkspaceMembership({
		userId: authState.userId,
	});

	const role = await getWorkspaceRole(authState.userId);

	if (!role || !allowedSettingsRoles.has(role)) {
		throw new Error("forbidden");
	}

	return {
		role,
		userId: authState.userId,
	};
};
