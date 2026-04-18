import {
	getOperationsSnapshot,
	listAccountAlerts,
	listAuditLogEntries,
	listOutboxJobs,
	listWebhookDeliveries,
} from "@repo/database";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

export const GET = async () => {
	const workspaceId = await resolveDefaultWorkspaceId();
	if (!workspaceId) {
		return Response.json(
			{ error: "no_workspace" },
			{ status: 503 },
		);
	}
	return Response.json({
		snapshot: await getOperationsSnapshot(workspaceId),
		accountAlerts: await listAccountAlerts(workspaceId, { limit: 10 }),
		webhookDeliveries: await listWebhookDeliveries(workspaceId, 10),
		outboxJobs: await listOutboxJobs(workspaceId, 10),
		auditLogEntries: await listAuditLogEntries(workspaceId, 10),
	});
};
