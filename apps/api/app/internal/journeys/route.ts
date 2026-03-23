import { listJourneys } from "@repo/database";

export const GET = async () =>
	Response.json({
		journeys: await listJourneys(),
	});
