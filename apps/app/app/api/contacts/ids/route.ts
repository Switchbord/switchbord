import { listContactIds } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireContactManagementAccess } from "@/lib/settings-auth";

const errorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	captureException(error);
	return NextResponse.json(
		{
			error: "request_failed",
			detail: error instanceof Error ? error.message : "unknown",
		},
		{ status: 500 },
	);
};

/**
 * GET /api/contacts/ids
 * Returns all contact IDs matching the filter (no pagination — used for select-all).
 * Capped at 10,000 contacts.
 */
export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await requireContactManagementAccess();
		const url = new URL(request.url);
		const tagFilter = url.searchParams.getAll("tag");
		const ids = await listContactIds({
			workspaceId,
			tagFilter: tagFilter.length > 0 ? tagFilter : undefined,
		});
		return NextResponse.json({ ids });
	} catch (error) {
		return errorResponse(error);
	}
};
