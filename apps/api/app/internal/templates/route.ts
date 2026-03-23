import { listTemplates } from "@repo/database";

export const GET = async () =>
	Response.json({
		templates: await listTemplates(),
	});
