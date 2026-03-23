import { listOutboxJobs } from "@repo/database";

export const GET = async () =>
	Response.json({
		outboxJobs: await listOutboxJobs(),
	});
