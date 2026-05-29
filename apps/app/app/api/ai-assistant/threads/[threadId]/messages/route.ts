/**
 * Margaret AI assistant — thread messages endpoints.
 *
 * GET  /api/ai-assistant/threads/[threadId]/messages — load messages for a thread
 * POST /api/ai-assistant/threads/[threadId]/messages — save messages to a thread
 */

import { auth } from "@repo/auth/server";
import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

type ThreadParams = { params: Promise<{ threadId: string }> };

const resolveThreadMessagesAccess = async (request: Request) => {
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

async function verifyThreadOwnership(
	threadId: string,
	userId: string,
	workspaceId: string,
) {
	const admin = createAdminClient();
	const { data, error } = await admin
		.from("ai_threads")
		.select("id")
		.eq("id", threadId)
		.eq("workspace_id", workspaceId)
		.eq("user_id", userId)
		.single();

	if (error || !data) {
		return false;
	}
	return true;
}

export async function GET(request: Request, { params }: ThreadParams) {
	try {
		const { userId, workspaceId } = await resolveThreadMessagesAccess(request);

		const { threadId } = await params;
		const owned = await verifyThreadOwnership(threadId, userId, workspaceId);
		if (!owned) {
			return NextResponse.json({ error: "not_found" }, { status: 404 });
		}

		const admin = createAdminClient();
		const { data, error } = await admin
			.from("ai_thread_messages")
			.select("id, role, content, tool_name, tool_call_id, created_at")
			.eq("thread_id", threadId)
			.order("created_at", { ascending: true });

		if (error) {
			console.error("[margaret-messages] Query error:", error);
			captureException(error);
			return NextResponse.json(
				{ error: "messages_query_failed" },
				{ status: 500 },
			);
		}

		return NextResponse.json({ messages: data ?? [] });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[margaret-messages] GET error:", error);
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
}

type MessageInput = {
	role: "user" | "assistant" | "tool";
	content: string;
	tool_name?: string | null;
	tool_call_id?: string | null;
	input_tokens?: number | null;
	output_tokens?: number | null;
};

type SaveMessagesBody = {
	messages: MessageInput[];
};

export async function POST(request: Request, { params }: ThreadParams) {
	try {
		const { userId, workspaceId } = await resolveThreadMessagesAccess(request);

		const { threadId } = await params;
		const owned = await verifyThreadOwnership(threadId, userId, workspaceId);
		if (!owned) {
			return NextResponse.json({ error: "not_found" }, { status: 404 });
		}

		const body = (await request.json()) as SaveMessagesBody;
		if (!body.messages?.length) {
			return NextResponse.json({ error: "messages_required" }, { status: 400 });
		}

		const admin = createAdminClient();

		// Insert messages
		const rows = body.messages.map((m) => ({
			thread_id: threadId,
			role: m.role,
			content: m.content,
			tool_name: m.tool_name ?? null,
			tool_call_id: m.tool_call_id ?? null,
			input_tokens: m.input_tokens ?? null,
			output_tokens: m.output_tokens ?? null,
		}));

		const { data, error } = await admin
			.from("ai_thread_messages")
			.insert(rows)
			.select("id, role, content, tool_name, tool_call_id, created_at");

		if (error) {
			console.error("[margaret-messages] Insert error:", error);
			captureException(error);
			return NextResponse.json(
				{ error: "messages_save_failed" },
				{ status: 500 },
			);
		}

		// Update thread updated_at and message count
		const { count } = await admin
			.from("ai_thread_messages")
			.select("*", { count: "exact", head: true })
			.eq("thread_id", threadId);

		await admin
			.from("ai_threads")
			.update({
				message_count: count ?? 0,
				updated_at: new Date().toISOString(),
			})
			.eq("id", threadId)
			.eq("workspace_id", workspaceId)
			.eq("user_id", userId);

		return NextResponse.json({ messages: data ?? [] }, { status: 201 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[margaret-messages] POST error:", error);
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
}
