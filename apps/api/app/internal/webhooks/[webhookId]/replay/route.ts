import { replayWebhookEvent } from "@repo/database";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

interface RouteContext {
	readonly params: Promise<{
		readonly webhookId: string;
	}>;
}

/**
 * BORD-45: Replay a webhook event by its webhook ID.
 * Workspace scoping is enforced in the database layer — replayWebhookEvent
 * resolves the current workspace and validates the event belongs to it before
 * allowing the replay. Audit logging is handled by the adapter.
 */
export const POST = async (_request: Request, context: RouteContext) => {
	const { webhookId } = await context.params;

	console.info(`[replay] POST /internal/webhooks/${webhookId}/replay`);

	const result = await replayWebhookEvent(
		webhookId,
		// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
		(await resolveDefaultWorkspaceId())!,
	);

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
