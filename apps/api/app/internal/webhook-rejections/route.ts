import { listWebhookRejections } from "@repo/database";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

export const GET = async () =>
	Response.json({
		webhookRejections: await listWebhookRejections(
			// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
			(await resolveDefaultWorkspaceId())!,
		),
	});
