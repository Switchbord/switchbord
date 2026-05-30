import { auth } from "@repo/auth/server";
import {
	applySLAToConversationInWorkspace,
	createWorkspaceSLAPolicy,
	deleteWorkspaceSLAPolicy,
	getBreachedConversationsInWorkspace,
	getWorkspaceSLAMetrics,
	listSLAPolicies,
	markFirstResponseInWorkspace,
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
 * GET — list SLA policies + metrics + breached conversations
 * Query params: ?include=metrics|breached (comma-separated)
 */
export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const url = new URL(request.url);
		const include = url.searchParams.get("include")?.split(",") ?? [];

		const policies = await listSLAPolicies(workspaceId);

		const result: Record<string, unknown> = { policies };

		if (include.includes("metrics")) {
			const metrics = await getWorkspaceSLAMetrics(workspaceId);
			result.metrics = metrics;
		}

		if (include.includes("breached")) {
			const breached = await getBreachedConversationsInWorkspace(workspaceId);
			result.breached = breached;
		}

		return NextResponse.json(result);
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[sla-list] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "sla_list_failed" }, { status: 500 });
	}
};

/**
 * POST — create a new SLA policy, or apply SLA to a conversation, or mark first response
 * Body for create: { action: "create", name, first_response_minutes?, next_response_minutes?, resolution_hours?, is_default? }
 * Body for apply:  { action: "apply", conversationId, policyId }
 * Body for mark:   { action: "markFirstResponse", conversationId }
 */
export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const payload = (await request.json()) as {
			action?: string;
			name?: string;
			first_response_minutes?: number;
			next_response_minutes?: number;
			resolution_hours?: number;
			is_default?: boolean;
			conversationId?: string;
			policyId?: string;
		};

		const action = payload.action ?? "create";

		if (action === "create") {
			if (
				!payload.name ||
				typeof payload.name !== "string" ||
				payload.name.trim().length === 0
			) {
				return NextResponse.json({ error: "name_required" }, { status: 400 });
			}

			if (payload.name.trim().length > 128) {
				return NextResponse.json({ error: "name_too_long" }, { status: 400 });
			}

			const policy = await createWorkspaceSLAPolicy(workspaceId, {
				name: payload.name.trim(),
				first_response_minutes: payload.first_response_minutes,
				next_response_minutes: payload.next_response_minutes,
				resolution_hours: payload.resolution_hours,
				is_default: payload.is_default,
			});

			return NextResponse.json({ policy }, { status: 201 });
		}

		if (action === "apply") {
			if (!payload.conversationId || !payload.policyId) {
				return NextResponse.json(
					{ error: "conversationId_and_policyId_required" },
					{ status: 400 },
				);
			}

			await applySLAToConversationInWorkspace(
				workspaceId,
				payload.conversationId,
				payload.policyId,
			);

			return NextResponse.json({ success: true });
		}

		if (action === "markFirstResponse") {
			if (!payload.conversationId) {
				return NextResponse.json(
					{ error: "conversationId_required" },
					{ status: 400 },
				);
			}

			await markFirstResponseInWorkspace(workspaceId, payload.conversationId);

			return NextResponse.json({ success: true });
		}

		return NextResponse.json({ error: "unknown_action" }, { status: 400 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[sla-create] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "sla_operation_failed" },
			{ status: 500 },
		);
	}
};

/**
 * DELETE — delete an SLA policy
 * Body: { id: string }
 */
export const DELETE = async (request: Request) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const payload = (await request.json()) as { id?: string };

		if (
			!payload.id ||
			typeof payload.id !== "string" ||
			payload.id.trim().length === 0
		) {
			return NextResponse.json({ error: "id_required" }, { status: 400 });
		}

		await deleteWorkspaceSLAPolicy(workspaceId, payload.id.trim());

		return NextResponse.json({ success: true });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[sla-delete] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "sla_delete_failed" }, { status: 500 });
	}
};
