import { getInboxSummary, listConversations } from "@repo/database";

export const GET = async () =>
	Response.json({
		summary: await getInboxSummary(),
		conversations: await listConversations(),
	});
