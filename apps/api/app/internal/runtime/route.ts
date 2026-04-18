import {
	getRuntimeStatus,
	listCampaigns,
	listJourneys,
	listOutboxJobs,
	listWebhookEvents,
} from "@repo/database";
import { providerConstraints } from "@repo/whatsapp";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

/**
 * BORD-45: Runtime status endpoint. Now resolves workspaceId via
 * resolveDefaultWorkspaceId and passes it explicitly to each query.
 */
export const GET = async () => {
	const workspaceId = await resolveDefaultWorkspaceId();
	if (!workspaceId) {
		return Response.json(
			{ error: "no_workspace" },
			{ status: 503 },
		);
	}
	return Response.json({
		runtime: await getRuntimeStatus(workspaceId),
		campaigns: await listCampaigns(workspaceId),
		journeys: await listJourneys(workspaceId),
		webhooks: await listWebhookEvents(workspaceId, 10),
		outboxJobs: await listOutboxJobs(workspaceId, 10),
		providerConstraints,
	});
};
