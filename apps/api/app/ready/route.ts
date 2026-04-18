import { getRuntimeStatus } from "@repo/database";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

export const GET = async () => {
	const workspaceId = await resolveDefaultWorkspaceId();
	if (!workspaceId) {
		return Response.json(
			{ ok: false, error: "no_workspace" },
			{ status: 503 },
		);
	}
	return Response.json(await getRuntimeStatus(workspaceId));
};
