import { auth } from "@repo/auth/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

/**
 * Workspace-member gate for journey APIs. Unlike settings, we allow every
 * active workspace role to read/write journey drafts. Publish is still
 * performed through this same gate — downstream logic can tighten further.
 */
export const requireJourneyAccess = async () => {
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

	return {
		role: access.role ?? "member",
		userId: authState.userId,
		workspaceId: access.workspace.id,
	};
};
