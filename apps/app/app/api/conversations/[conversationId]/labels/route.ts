import { auth } from "@repo/auth/server";
import {
	addLabelToConversationInWorkspace,
	getConversationLabelsInWorkspace,
	removeLabelFromConversationInWorkspace,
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

interface RouteContext {
	readonly params: Promise<{
		readonly conversationId: string;
	}>;
}

const validateId = (id: string) => {
	const normalized = id.trim();
	if (!normalized || normalized.length > 128) {
		throw new Error("invalid_id");
	}
	return normalized;
};

const validateLabelId = (labelId: unknown): string => {
	if (typeof labelId !== "string" || labelId.trim().length === 0) {
		throw new Error("invalid_label_id");
	}
	return labelId.trim();
};

/**
 * GET — get labels for a conversation
 */
export const GET = async (_request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const { conversationId } = await context.params;
		const normalizedConversationId = validateId(conversationId);

		const labels = await getConversationLabelsInWorkspace(
			workspaceId,
			normalizedConversationId,
		);

		return NextResponse.json({ labels });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof Error && error.message === "invalid_id") {
			return NextResponse.json({ error: "invalid_id" }, { status: 400 });
		}
		console.error("[conversation-labels-list] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "labels_list_failed" }, { status: 500 });
	}
};

/**
 * POST — add a label to a conversation
 * Body: { labelId: string }
 */
export const POST = async (request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const { conversationId } = await context.params;
		const normalizedConversationId = validateId(conversationId);

		const payload = (await request.json()) as { labelId?: unknown };
		const labelId = validateLabelId(payload.labelId);

		await addLabelToConversationInWorkspace(
			workspaceId,
			normalizedConversationId,
			labelId,
		);

		return NextResponse.json({ success: true }, { status: 201 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (
			error instanceof Error &&
			(error.message === "invalid_id" ||
				error.message === "invalid_label_id" ||
				error.message === "conversation not found in workspace" ||
				error.message === "label not found in workspace")
		) {
			return NextResponse.json({ error: error.message }, { status: 400 });
		}
		console.error("[conversation-labels-add] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "label_add_failed" }, { status: 500 });
	}
};

/**
 * DELETE — remove a label from a conversation
 * Body: { labelId: string }
 */
export const DELETE = async (request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const { conversationId } = await context.params;
		const normalizedConversationId = validateId(conversationId);

		const payload = (await request.json()) as { labelId?: unknown };
		const labelId = validateLabelId(payload.labelId);

		await removeLabelFromConversationInWorkspace(
			workspaceId,
			normalizedConversationId,
			labelId,
		);

		return NextResponse.json({ success: true });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (
			error instanceof Error &&
			(error.message === "invalid_id" || error.message === "invalid_label_id")
		) {
			return NextResponse.json({ error: error.message }, { status: 400 });
		}
		console.error("[conversation-labels-remove] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "label_remove_failed" }, { status: 500 });
	}
};
