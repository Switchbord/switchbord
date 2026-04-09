import { queueOutboxJob } from "@repo/database";

export const POST = async () => {
	try {
		const job = await queueOutboxJob({
			jobType: "template.sync",
			priority: 50,
			dedupeKey: "template.sync:manual",
			maxAttempts: 3,
		});

		return Response.json({
			ok: true,
			jobId: job.id,
			message: "Template sync job queued",
		});
	} catch (error) {
		const message = error instanceof Error ? error.message : "Unknown error";
		return Response.json({ ok: false, error: message }, { status: 500 });
	}
};
