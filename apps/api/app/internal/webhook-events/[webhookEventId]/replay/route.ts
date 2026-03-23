import { replayWebhookDelivery } from "@repo/database";

interface RouteContext {
	readonly params: Promise<{
		readonly webhookEventId: string;
	}>;
}

export const POST = async (_request: Request, context: RouteContext) => {
	const { webhookEventId } = await context.params;
	const result = await replayWebhookDelivery(webhookEventId);

	if (!result) {
		return Response.json(
			{
				error: "webhook_delivery_not_found",
			},
			{ status: 404 },
		);
	}

	return Response.json(
		{
			accepted: true,
			delivery: result.delivery,
			job: result.job,
		},
		{ status: 202 },
	);
};
