import { listContacts } from "@repo/database";

export const GET = async () =>
	Response.json({
		contacts: await listContacts(),
	});
