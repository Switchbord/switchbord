import { getInboxSummary, listConversations } from "@repo/database";
import { type NextRequest } from "next/server";

export const GET = async (req: NextRequest) => {
	const { searchParams } = req.nextUrl;
	const limit = Math.min(
		Number.parseInt(searchParams.get("limit") ?? "50", 10) || 50,
		200,
	);
	const offset = Math.max(
		Number.parseInt(searchParams.get("offset") ?? "0", 10) || 0,
		0,
	);
	return Response.json({
		summary: await getInboxSummary(),
		conversations: await listConversations(limit, offset),
	});
};
