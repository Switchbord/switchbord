/**
 * Margaret AI assistant API — streaming chat endpoint.
 *
 * POST /api/ai-assistant
 * Body: { messages: UIMessage[], context?: PageContext, modelRef?: string, threadId?: string }
 * Returns: SSE stream via toUIMessageStreamResponse()
 */

import type { PageContext } from "@repo/ai";
import {
	ASSISTANT_TOOLS,
	buildSystemPrompt,
	resolveModel,
	splitModelRef,
} from "@repo/ai";
import { auth } from "@repo/auth/server";
import { createAdminClient } from "@repo/database";
import { streamText } from "ai";
import { NextResponse } from "next/server";

export const maxDuration = 60;

type RequestBody = {
	messages: { role: string; parts: { type: string; text?: string }[] }[];
	context?: PageContext;
	modelRef?: string;
	threadId?: string;
};

export async function POST(request: Request) {
	try {
		// Auth guard — require authenticated session
		const authState = await auth();
		if (!authState.userId) {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		// Workspace membership check — query workspace_members directly
		const adminClient = createAdminClient();
		const { data: membership } = await adminClient
			.from("workspace_members")
			.select("user_id")
			.eq("user_id", authState.userId)
			.limit(1)
			.maybeSingle();

		if (!membership) {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		const body = (await request.json()) as RequestBody;
		const { messages, context, modelRef, threadId } = body;

		if (!messages?.length) {
			return NextResponse.json({ error: "messages_required" }, { status: 400 });
		}

		// Save user message to thread if threadId provided
		if (threadId) {
			await saveThreadMessage(threadId, messages[messages.length - 1]);
		}

		const modelRefStr =
			modelRef ??
			process.env.AI_ASSISTANT_MODEL ??
			"anthropic/claude-sonnet-4-5";
		const { provider, modelId } = splitModelRef(modelRefStr);
		const apiKey = getApiKeyForProvider(provider);

		if (!apiKey) {
			return NextResponse.json(
				{ error: `${provider}_api_key_not_configured` },
				{ status: 503 },
			);
		}

		const model = resolveModel(provider, modelId, apiKey);

		const result = streamText({
			model,
			system: buildSystemPrompt(context),
			messages: messages.map((m) => ({
				role: m.role as "user" | "assistant",
				content: m.parts
					.filter(
						(p): p is { type: "text"; text: string } =>
							p.type === "text" && "text" in p && typeof p.text === "string",
					)
					.map((p) => p.text)
					.join("\n"),
			})),
			tools: ASSISTANT_TOOLS,
			temperature: 0.7,
			abortSignal: request.signal,
			onFinish: async (completion) => {
				// Save assistant message to thread if threadId provided
				if (threadId) {
					const assistantContent = completion.text ?? "";
					if (assistantContent) {
						await saveMessageDirect(threadId, {
							role: "assistant",
							content: assistantContent,
							input_tokens: completion.usage?.inputTokens ?? null,
							output_tokens: completion.usage?.outputTokens ?? null,
						});
					}
				}
			},
		});

		return result.toUIMessageStreamResponse();
	} catch (error) {
		console.error("[margaret] Error:", error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "margaret_error" },
			{ status: 500 },
		);
	}
}

async function saveThreadMessage(
	threadId: string,
	message: { role: string; parts: { type: string; text?: string }[] },
) {
	const content = message.parts
		.filter(
			(p): p is { type: "text"; text: string } =>
				p.type === "text" && "text" in p && typeof p.text === "string",
		)
		.map((p) => p.text)
		.join("\n");

	if (!content) return;

	await saveMessageDirect(threadId, {
		role: message.role as "user" | "assistant" | "tool",
		content,
	});
}

async function saveMessageDirect(
	threadId: string,
	message: {
		role: "user" | "assistant" | "tool";
		content: string;
		tool_name?: string | null;
		tool_call_id?: string | null;
		input_tokens?: number | null;
		output_tokens?: number | null;
	},
) {
	try {
		const admin = createAdminClient();
		await admin.from("ai_thread_messages").insert({
			thread_id: threadId,
			role: message.role,
			content: message.content,
			tool_name: message.tool_name ?? null,
			tool_call_id: message.tool_call_id ?? null,
			input_tokens: message.input_tokens ?? null,
			output_tokens: message.output_tokens ?? null,
		});

		// Update thread timestamp
		await admin
			.from("ai_threads")
			.update({ updated_at: new Date().toISOString() })
			.eq("id", threadId);
	} catch (err) {
		console.error("[margaret] Failed to save message:", err);
	}
}

function getApiKeyForProvider(provider: string): string | undefined {
	switch (provider) {
		case "anthropic":
			return process.env.ANTHROPIC_API_KEY;
		case "openai":
			return process.env.OPENAI_API_KEY;
		case "openrouter":
			return process.env.OPENROUTER_API_KEY;
		default:
			return undefined;
	}
}
