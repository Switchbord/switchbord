import { getConversationById, resolveCallerWorkspace } from "@repo/database";

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
	}>;
}

const resolveWorkspaceIdFromRequest = async (request: Request) => {
	const workspaceHeader = request.headers.get("x-workspace-id")?.trim();
	if (workspaceHeader) {
		return workspaceHeader;
	}

	const userId = request.headers.get("x-user-id")?.trim();
	if (!userId) {
		return null;
	}
	const workspace = await resolveCallerWorkspace(userId).catch(() => null);
	return workspace?.id ?? null;
};

export const GET = async (request: Request, context: RouteContext) => {
	const workspaceId = await resolveWorkspaceIdFromRequest(request);
	if (!workspaceId) {
		return Response.json(
			{ error: "workspace_id_required" },
			{ status: 400 },
		);
	}
	const { conversationId } = await context.params;
	const conversation = await getConversationById(conversationId, workspaceId);

	if (!conversation) {
		return Response.json(
			{
				error: "conversation_not_found",
			},
			{ status: 404 },
		);
	}

	return Response.json({
		conversation,
	});
};
