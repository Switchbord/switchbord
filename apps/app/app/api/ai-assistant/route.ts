/**
 * Margaret AI assistant API — streaming chat endpoint.
 *
 * POST /api/ai-assistant
 * Body: { messages: UIMessage[], context?: PageContext, modelRef?: string }
 * Returns: SSE stream via toUIMessageStreamResponse()
 */

import type { PageContext } from "@repo/ai";
import {
	ASSISTANT_TOOLS,
	buildSystemPrompt,
	resolveModel,
	splitModelRef,
} from "@repo/ai";
import { streamText } from "ai";
import { NextResponse } from "next/server";

export const maxDuration = 60;

type RequestBody = {
	messages: { role: string; parts: { type: string; text?: string }[] }[];
	context?: PageContext;
	modelRef?: string;
};

export async function POST(request: Request) {
	try {
		const body = (await request.json()) as RequestBody;
		const { messages, context, modelRef } = body;

		if (!messages?.length) {
			return NextResponse.json({ error: "messages_required" }, { status: 400 });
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
