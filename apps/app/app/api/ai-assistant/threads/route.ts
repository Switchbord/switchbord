/**
 * Margaret AI assistant — thread management endpoints.
 *
 * GET  /api/ai-assistant/threads — list recent threads for current user
 * POST /api/ai-assistant/threads — create a new thread
 */

import { auth } from "@repo/auth/server";
import { createAdminClient, getWorkspaceContext } from "@repo/database";
import { NextResponse } from "next/server";

export async function GET() {
	try {
		const authState = await auth();
		if (!authState.userId) {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		const admin = createAdminClient();
		const { data, error } = await admin
			.from("ai_threads")
			.select(
				"id, title, context_type, context_id, message_count, created_at, updated_at",
			)
			.eq("user_id", authState.userId)
			.order("updated_at", { ascending: false })
			.limit(10);

		if (error) {
			console.error("[margaret-threads] Query error:", error);
			return NextResponse.json(
				{ error: "threads_query_failed" },
				{ status: 500 },
			);
		}

		return NextResponse.json({ threads: data ?? [] });
	} catch (error) {
		console.error("[margaret-threads] GET error:", error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "threads_error" },
			{ status: 500 },
		);
	}
}

type CreateThreadBody = {
	title?: string;
	context_type?: "inbox" | "conversation" | "contact" | "settings" | null;
	context_id?: string | null;
};

export async function POST(request: Request) {
	try {
		const authState = await auth();
		if (!authState.userId) {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		const body = (await request.json()) as CreateThreadBody;
		const workspace = await getWorkspaceContext();

		const admin = createAdminClient();
		const { data, error } = await admin
			.from("ai_threads")
			.insert({
				workspace_id: workspace.id,
				user_id: authState.userId,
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
			return NextResponse.json(
				{ error: "thread_create_failed" },
				{ status: 500 },
			);
		}

		return NextResponse.json({ thread: data }, { status: 201 });
	} catch (error) {
		console.error("[margaret-threads] POST error:", error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "thread_create_error" },
			{ status: 500 },
		);
	}
}
