import { queueOutboxJob } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

export const POST = async () => {
	try {
		// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
		const workspaceId = (await resolveDefaultWorkspaceId())!;
		const job = await queueOutboxJob({
			jobType: "template.sync",
			priority: 50,
			dedupeKey: "template.sync:manual",
			maxAttempts: 3,
			workspaceId,
		});

		return Response.json({
			ok: true,
			jobId: job.id,
			message: "Template sync job queued",
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : "Unknown error";
		captureException(error);
		return Response.json({ ok: false, error: message }, { status: 500 });
	}
};
