import { listContacts } from "@repo/database";
import type { NextRequest } from "next/server";
import { resolveDefaultWorkspaceId } from "@/lib/workspace-resolver";

export const GET = async (req: NextRequest) => {
	const workspaceId = await resolveDefaultWorkspaceId();
	if (!workspaceId) {
		return Response.json(
			{ error: "no_workspace" },
			{ status: 503 },
		);
	}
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
		contacts: await listContacts(limit, offset, workspaceId),
	});
};
