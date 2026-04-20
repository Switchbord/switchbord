import { listWebhookEvents } from "@repo/database";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

export const GET = async () =>
	Response.json({
		// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
		webhooks: await listWebhookEvents((await resolveDefaultWorkspaceId())!),
	});
