/**
 * Agent test chat API — streaming chat endpoint for testing agent configs.
 *
 * POST /api/agents/[id]/chat
 * Body: { messages: { role: "user" | "assistant"; content: string }[] }
 * Returns: SSE stream via toTextStreamResponse()
 */

import { resolveModel, splitModelRef } from "@repo/ai";
import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { streamText } from "ai";
import { NextResponse } from "next/server";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const maxDuration = 60;

type ChatMessage = {
	role: "user" | "assistant";
	content: string;
};

type RequestBody = {
	messages: ChatMessage[];
};

/**
 * Map short model names stored in ai_agents.model to provider/modelId refs.
 * The agents table stores values like "gpt-4o" — we need to resolve the provider.
 */
const MODEL_REF_MAP: Record<string, string> = {
	"gpt-4o": "openai/gpt-4o",
	"gpt-4o-mini": "openai/gpt-4o-mini",
	"claude-sonnet-4": "anthropic/claude-sonnet-4-5",
	"claude-haiku-3.5": "anthropic/claude-haiku-3-5",
	o1: "openai/o1",
};

function resolveModelRef(model: string): string {
	if (model.includes("/")) return model;
	return MODEL_REF_MAP[model] ?? `openai/${model}`;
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

export async function POST(
	request: Request,
	{ params }: { params: Promise<{ id: string }> },
) {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const { id } = await params;

		const body = (await request.json()) as RequestBody;
		const { messages } = body;

		if (!messages?.length) {
			return NextResponse.json({ error: "messages_required" }, { status: 400 });
		}

		// Load agent config from the database
		const admin = createAdminClient();
		const { data: agent, error } = await admin
			.from("ai_agents")
			.select(
				"id, name, system_prompt, model, temperature, max_tokens, workspace_id",
			)
			.eq("id", id)
			.eq("workspace_id", workspaceId)
			.maybeSingle();

		if (error) {
			throw new Error(error.message);
		}
		if (!agent) {
			return NextResponse.json({ error: "agent_not_found" }, { status: 404 });
		}

		// Resolve the LLM model
		const modelRef = resolveModelRef(agent.model);
		const { provider, modelId } = splitModelRef(modelRef);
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
			system: agent.system_prompt,
			messages: messages.map((m) => ({
				role: m.role,
				content: m.content,
			})),
			temperature: agent.temperature,
			maxOutputTokens: agent.max_tokens,
			abortSignal: request.signal,
		});

		return result.toTextStreamResponse();
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[agent-chat] Error:", error);
		captureException(error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
}
