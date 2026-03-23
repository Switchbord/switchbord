import { listWebhookDeliveries } from "@repo/database";

export const GET = async (request: Request) => {
	const limit = Number.parseInt(
		new URL(request.url).searchParams.get("limit") ?? "25",
		10,
	);

	return Response.json({
		webhookDeliveries: await listWebhookDeliveries(
			Number.isNaN(limit) ? 25 : Math.min(Math.max(limit, 1), 100),
		),
	});
};
