import {
	getRequestAuth,
	getRequestOperatorAccess,
	preloadAppShellForPage,
} from "@/lib/request-scope";

/**
 * Workspace-member gate for journey APIs. Unlike settings, we allow every
 * active workspace role to read/write journey drafts. Publish is still
 * performed through this same gate — downstream logic can tighten further.
 *
 * Auth and access come from the request memo (BORD-1097), shared with
 * AppShell on pages. `preloadAppShell: false` for a page without AppShell.
 */
export const requireJourneyAccess = async (options?: {
	readonly preloadAppShell?: false;
}) => {
	const authState = await getRequestAuth();

	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await getRequestOperatorAccess({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status !== "active" || !access.workspace?.id) {
		throw new Error("forbidden");
	}

	if (options?.preloadAppShell !== false) {
		preloadAppShellForPage({
			workspaceId: access.workspace.id,
			userId: authState.userId,
			email: authState.user?.email ?? null,
		});
	}

	return {
		role: access.role ?? "member",
		userId: authState.userId,
		workspaceId: access.workspace.id,
	};
};
