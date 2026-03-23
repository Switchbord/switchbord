import { getWebhookEventById } from "@repo/database";

interface RouteContext {
	readonly params: Promise<{
		readonly webhookId: string;
	}>;
}

export const GET = async (_request: Request, context: RouteContext) => {
	const { webhookId } = await context.params;
	const webhook = await getWebhookEventById(webhookId);

	if (!webhook) {
		return Response.json(
			{
				error: "webhook_not_found",
			},
			{ status: 404 },
		);
	}

	return Response.json({
		webhook,
	});
};
