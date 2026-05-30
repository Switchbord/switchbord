import { auth } from "@repo/auth/server";
import {
	createWorkspaceLabel,
	deleteWorkspaceLabel,
	listWorkspaceLabels,
} from "@repo/database";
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
 * GET — list all labels in the workspace
 */
export const GET = async () => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const labels = await listWorkspaceLabels(workspaceId);

		return NextResponse.json({ labels });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[labels-list] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "labels_list_failed" }, { status: 500 });
	}
};

/**
 * POST — create a new label
 * Body: { name: string, color?: string }
 */
export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const payload = (await request.json()) as {
			name?: string;
			color?: string;
		};

		if (
			!payload.name ||
			typeof payload.name !== "string" ||
			payload.name.trim().length === 0
		) {
			return NextResponse.json({ error: "name_required" }, { status: 400 });
		}

		if (payload.name.trim().length > 64) {
			return NextResponse.json({ error: "name_too_long" }, { status: 400 });
		}

		const color =
			payload.color && /^#[0-9a-fA-F]{6}$/.test(payload.color)
				? payload.color
				: "#6366f1";

		const label = await createWorkspaceLabel(
			workspaceId,
			payload.name.trim(),
			color,
		);

		return NextResponse.json({ label }, { status: 201 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		// Handle unique constraint violation
		if (
			error instanceof Error &&
			(error.message.includes("unique") || error.message.includes("duplicate"))
		) {
			return NextResponse.json({ error: "label_name_exists" }, { status: 409 });
		}
		console.error("[labels-create] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "label_create_failed" }, { status: 500 });
	}
};

/**
 * DELETE — delete a label
 * Body: { labelId: string }
 */
export const DELETE = async (request: Request) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const payload = (await request.json()) as { labelId?: string };

		if (
			!payload.labelId ||
			typeof payload.labelId !== "string" ||
			payload.labelId.trim().length === 0
		) {
			return NextResponse.json({ error: "label_id_required" }, { status: 400 });
		}

		await deleteWorkspaceLabel(workspaceId, payload.labelId.trim());

		return NextResponse.json({ success: true });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[labels-delete] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "label_delete_failed" }, { status: 500 });
	}
};
