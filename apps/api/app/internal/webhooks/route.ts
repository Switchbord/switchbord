import { listWebhookEvents } from "@repo/database";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

export const GET = async () =>
	Response.json({
		webhooks: await listWebhookEvents((await resolveDefaultWorkspaceId())!),
	});
