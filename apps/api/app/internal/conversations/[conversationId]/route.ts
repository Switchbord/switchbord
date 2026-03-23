import { getConversationById } from "@repo/database";

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
	}>;
}

export const GET = async (_request: Request, context: RouteContext) => {
	const { conversationId } = await context.params;
	const conversation = await getConversationById(conversationId);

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
