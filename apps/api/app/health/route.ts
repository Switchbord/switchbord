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
	const runtime = await getRuntimeStatus(workspaceId);

	return Response.json({
		ok: true,
		service: "api",
		buildVersion: runtime.buildVersion,
		environment: runtime.environment,
		timestamp: new Date().toISOString(),
	});
};
