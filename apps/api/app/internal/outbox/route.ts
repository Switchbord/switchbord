import { listOutboxJobs } from "@repo/database";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

export const GET = async () => {
	const workspaceId = await resolveDefaultWorkspaceId();
	if (!workspaceId) {
		return Response.json(
			{ error: "no_workspace" },
			{ status: 503 },
		);
	}
	return Response.json({
		outboxJobs: await listOutboxJobs(workspaceId),
	});
};
