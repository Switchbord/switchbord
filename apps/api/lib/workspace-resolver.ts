import { createAdminClient } from "@repo/database";

/**
 * Resolve the first workspace ID from the database.
 * Used by internal/admin routes that need a workspaceId but don't
 * have one from the request context.
 */
export const resolveDefaultWorkspaceId = async (): Promise<string | null> => {
	try {
		const admin = createAdminClient();
		const result = await admin
			.from("workspaces")
			.select("id")
			.order("created_at", { ascending: true })
			.limit(1)
			.maybeSingle();
		return result.data?.id ?? null;
	} catch {
		return null;
	}
};
