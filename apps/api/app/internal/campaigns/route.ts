import { listCampaigns } from "@repo/database";

export const GET = async () =>
	Response.json({
		campaigns: await listCampaigns(),
	});
