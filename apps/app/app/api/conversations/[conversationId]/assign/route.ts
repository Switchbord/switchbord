import { auth } from "@repo/auth/server";
import {
	assignConversationToOperator,
	broadcastEvent,
	CONVERSATION_UPDATED,
	unassignConversationFromOperator,
} from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const assignSchema = z.object({
	operatorId: z.string().uuid().optional(),
});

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

/**
 * PATCH — assign or unassign a conversation.
 * Body: { operatorId?: string }
 * - operatorId present and non-null → assign/reassign to that operator
 * - operatorId null/missing → unassign
 */
export const PATCH = async (request: Request, context: RouteContext) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const { conversationId } = await context.params;
		const normalizedConversationId = validateId(conversationId);

		const parsed = assignSchema.safeParse(await request.json());
		if (!parsed.success) {
			return NextResponse.json(
				{ error: "invalid_payload", issues: parsed.error.flatten() },
				{ status: 400 },
			);
		}
		const { operatorId } = parsed.data;

		if (!operatorId) {
			// Unassign
			await unassignConversationFromOperator(
				workspaceId,
				normalizedConversationId,
			);
		} else {
			// Validate operatorId
			const normalizedOperatorId = operatorId.trim();
			if (!normalizedOperatorId || normalizedOperatorId.length > 128) {
				return NextResponse.json(
					{ error: "invalid_operator_id" },
					{ status: 400 },
				);
			}

			await assignConversationToOperator(
				workspaceId,
				normalizedConversationId,
				normalizedOperatorId,
			);
		}

		// BORD-203: Notify realtime subscribers that the conversation changed.
		void broadcastEvent(workspaceId, CONVERSATION_UPDATED, {
			conversationId: normalizedConversationId,
			action: operatorId ? "assigned" : "unassigned",
		});

		return NextResponse.json({ success: true });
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
		console.error("[conversation-assign] Error:", error);
		return NextResponse.json({ error: "assignment_failed" }, { status: 500 });
	}
};
