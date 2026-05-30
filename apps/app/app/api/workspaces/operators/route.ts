import { auth } from "@repo/auth/server";
import { listWorkspaceOperators } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const resolveInboxAccess = async () => {
	const authState = await auth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status !== "active" || !access.workspace) {
		throw new Error("forbidden");
	}

	return { userId: authState.userId, workspaceId: access.workspace.id };
};

/**
 * GET — list workspace operators with their current open conversation load
 */
export const GET = async () => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const operators = await listWorkspaceOperators(workspaceId);

		return NextResponse.json({ operators });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[workspace-operators] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "operators_list_failed" },
			{ status: 500 },
		);
	}
};
