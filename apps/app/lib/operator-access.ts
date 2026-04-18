import { resolveOperatorWorkspaceAccess } from "@repo/database";
import { readCurrentWorkspaceIdCookie } from "@/lib/workspace-cookie";

export const resolveOperatorWorkspaceAccessForRequest = async (input: {
	readonly userId: string;
	readonly email?: string | null;
	readonly emailConfirmed?: boolean;
}) => {
	const preferredWorkspaceId = await readCurrentWorkspaceIdCookie();
	return resolveOperatorWorkspaceAccess({
		...input,
		preferredWorkspaceId,
	});
};
