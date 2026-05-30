/**
 * Margaret AI assistant — thread management endpoints.
 *
 * GET  /api/ai-assistant/threads — list recent threads for current user
 * POST /api/ai-assistant/threads — create a new thread
 */

import { auth } from "@repo/auth/server";
import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const resolveThreadsAccess = async (request: Request) => {
	const authState = await auth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		request,
	});

	if (access.status !== "active" || !access.workspace?.id) {
		throw new Error("forbidden");
	}

	return {
		userId: authState.userId,
		workspaceId: access.workspace.id,
	};
};

export async function GET(request: Request) {
	try {
		const { userId, workspaceId } = await resolveThreadsAccess(request);

		const admin = createAdminClient();
		const { data, error } = await admin
			.from("ai_threads")
			.select(
				"id, title, context_type, context_id, message_count, created_at, updated_at",
			)
			.eq("workspace_id", workspaceId)
			.eq("user_id", userId)
			.order("updated_at", { ascending: false })
			.limit(10);

		if (error) {
			console.error("[margaret-threads] Query error:", error);
			captureException(error);
			return NextResponse.json(
				{ error: "threads_query_failed" },
				{ status: 500 },
			);
		}

		return NextResponse.json({ threads: data ?? [] });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[margaret-threads] GET error:", error);
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
}

type CreateThreadBody = {
	title?: string;
	context_type?: "inbox" | "conversation" | "contact" | "settings" | null;
	context_id?: string | null;
};

export async function POST(request: Request) {
	try {
		const { userId, workspaceId } = await resolveThreadsAccess(request);
		const body = (await request.json()) as CreateThreadBody;

		const admin = createAdminClient();
		const { data, error } = await admin
			.from("ai_threads")
			.insert({
				workspace_id: workspaceId,
				user_id: userId,
				title: body.title ?? null,
				context_type: body.context_type ?? null,
				context_id: body.context_id ?? null,
				message_count: 0,
			})
			.select(
				"id, title, context_type, context_id, message_count, created_at, updated_at",
			)
			.single();

		if (error) {
			console.error("[margaret-threads] Insert error:", error);
			captureException(error);
			return NextResponse.json(
				{ error: "thread_create_failed" },
				{ status: 500 },
			);
		}

		return NextResponse.json({ thread: data }, { status: 201 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[margaret-threads] POST error:", error);
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
}
