import {
	getOperationsSnapshot,
	listAuditLogEntries,
	listOutboxJobs,
	listWebhookDeliveries,
} from "@repo/database";

export const GET = async () =>
	Response.json({
		snapshot: await getOperationsSnapshot(),
		webhookDeliveries: await listWebhookDeliveries(10),
		outboxJobs: await listOutboxJobs(10),
		auditLogEntries: await listAuditLogEntries(10),
	});
