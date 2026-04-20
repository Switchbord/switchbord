import { replayWebhookDelivery } from "@repo/database";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

interface RouteContext {
	readonly params: Promise<{
		readonly webhookEventId: string;
	}>;
}

/**
 * BORD-45: Replay a specific webhook delivery.
 * Workspace scoping is enforced in the database layer — replayWebhookDelivery
 * resolves the current workspace and validates the event belongs to it before
 * allowing the replay. Audit logging is handled by the adapter.
 */
export const POST = async (_request: Request, context: RouteContext) => {
	const { webhookEventId } = await context.params;

	console.info(
		`[replay] POST /internal/webhook-events/${webhookEventId}/replay`,
	);

	const result = await replayWebhookDelivery(
		webhookEventId,
		// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
		(await resolveDefaultWorkspaceId())!,
	);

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
