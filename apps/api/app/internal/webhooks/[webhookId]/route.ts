import { getWebhookEventById } from "@repo/database";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

interface RouteContext {
	readonly params: Promise<{
		readonly webhookId: string;
	}>;
}

export const GET = async (_request: Request, context: RouteContext) => {
	const { webhookId } = await context.params;
	const webhook = await getWebhookEventById(
		webhookId,
		// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
		(await resolveDefaultWorkspaceId())!,
	);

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
