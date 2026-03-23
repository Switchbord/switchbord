import { replayWebhookEvent } from "@repo/database";

interface RouteContext {
	readonly params: Promise<{
		readonly webhookId: string;
	}>;
}

export const POST = async (_request: Request, context: RouteContext) => {
	const { webhookId } = await context.params;
	const result = await replayWebhookEvent(webhookId);

	if (!result) {
		return Response.json(
			{
				error: "webhook_not_found",
			},
			{ status: 404 },
		);
	}

	return Response.json({
		accepted: true,
		replayedFromId: result.replayedFromId,
		webhookEvent: result.webhookEvent,
		outboxJob: result.outboxJob,
	});
};
