import { listAuditLogEntries } from "@repo/database";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

export const GET = async (request: Request) => {
	const workspaceId = await resolveDefaultWorkspaceId();
	if (!workspaceId) {
		return Response.json(
			{ error: "no_workspace" },
			{ status: 503 },
		);
	}
	const limit = Number.parseInt(
		new URL(request.url).searchParams.get("limit") ?? "25",
		10,
	);

	return Response.json({
		auditLogEntries: await listAuditLogEntries(
			workspaceId,
			Number.isNaN(limit) ? 25 : Math.min(Math.max(limit, 1), 100),
		),
	});
};
