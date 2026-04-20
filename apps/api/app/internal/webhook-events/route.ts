import { listWebhookDeliveries } from "@repo/database";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

export const GET = async (request: Request) => {
	const limit = Number.parseInt(
		new URL(request.url).searchParams.get("limit") ?? "25",
		10,
	);
	// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
	const workspaceId = (await resolveDefaultWorkspaceId())!;

	return Response.json({
		webhookDeliveries: await listWebhookDeliveries(
			workspaceId,
			Number.isNaN(limit) ? 25 : Math.min(Math.max(limit, 1), 100),
		),
	});
};
