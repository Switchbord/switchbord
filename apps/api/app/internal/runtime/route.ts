import {
	getRuntimeStatus,
	listCampaigns,
	listJourneys,
	listOutboxJobs,
	listWebhookEvents,
} from "@repo/database";
import { providerConstraints } from "@repo/whatsapp";

/**
 * BORD-45: Runtime status endpoint. All data functions called here are
 * already workspace-scoped via resolveWorkspaceContext() in the Supabase
 * adapter, which resolves to the single-tenant workspace from
 * DEFAULT_WORKSPACE_SLUG. This is safe for single-tenant alpha.
 *
 * TODO(multi-tenant): When multi-workspace support is added, the workspace
 * ID must be extracted from the authenticated request and passed through
 * to each query function.
 */
export const GET = async () =>
	Response.json({
		runtime: await getRuntimeStatus(),
		campaigns: await listCampaigns(),
		journeys: await listJourneys(),
		webhooks: await listWebhookEvents(10),
		outboxJobs: await listOutboxJobs(10),
		providerConstraints,
	});
