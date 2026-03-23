import { listWebhookRejections } from "@repo/database";

export const GET = async () =>
	Response.json({
		webhookRejections: await listWebhookRejections(),
	});
