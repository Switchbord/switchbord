import { listWebhookEvents } from "@repo/database";

export const GET = async () =>
	Response.json({
		webhooks: await listWebhookEvents(),
	});
