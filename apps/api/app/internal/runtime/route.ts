import {
	getRuntimeStatus,
	listCampaigns,
	listJourneys,
	listOutboxJobs,
	listWebhookEvents,
} from "@repo/database";
import { providerConstraints } from "@repo/whatsapp";

export const GET = async () =>
	Response.json({
		runtime: await getRuntimeStatus(),
		campaigns: await listCampaigns(),
		journeys: await listJourneys(),
		webhooks: await listWebhookEvents(10),
		outboxJobs: await listOutboxJobs(10),
		providerConstraints,
	});
