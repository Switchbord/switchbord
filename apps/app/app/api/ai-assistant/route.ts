/**
 * Margaret AI assistant API — streaming chat endpoint.
 *
 * POST /api/ai-assistant
 * Body: { messages: UIMessage[], context?: PageContext, modelRef?: string,
 *         thinkingLevel?: ThinkingLevel, threadId?: string }
 * Returns: SSE stream via toUIMessageStreamResponse({ sendReasoning: true })
 */

import type { PageContext, ThinkingLevel } from "@repo/ai";
import {
	buildAssistantTools,
	buildSystemPrompt,
	getReasoningModeForRef,
	mapLevelToOpenRouterReasoning,
	recordLlmUsage,
	resolveModel,
	splitModelRef,
} from "@repo/ai";
import { auth } from "@repo/auth/server";
import { createAdminClient } from "@repo/database";
import { streamText } from "ai";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

export const maxDuration = 60;

type RequestBody = {
	messages: { role: string; parts: { type: string; text?: string }[] }[];
	context?: PageContext;
	modelRef?: string;
	thinkingLevel?: ThinkingLevel;
	threadId?: string;
};

type AssistantAccess = {
	readonly workspaceId: string;
	readonly actorUserId: string;
};

const resolveAssistantAccess = async (
	request: Request,
): Promise<AssistantAccess> => {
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
		workspaceId: access.workspace.id,
		actorUserId: authState.userId,
	};
};

export async function POST(request: Request) {
	try {
		const { workspaceId, actorUserId } = await resolveAssistantAccess(request);

		const body = (await request.json()) as RequestBody;
		const { messages, context, modelRef, thinkingLevel, threadId } = body;

		if (!messages?.length) {
			return NextResponse.json({ error: "messages_required" }, { status: 400 });
		}

		// Save user message to thread if threadId provided
		if (threadId) {
			await saveThreadMessage(
				threadId,
				messages[messages.length - 1],
				workspaceId,
			);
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

		// BORD-325: translate ThinkingLevel → OpenRouter reasoning payload.
		// When the model doesn't support reasoning, payload is undefined and
		// providerOptions.openrouter is omitted entirely.
		const reasoningMode = getReasoningModeForRef(modelRefStr);
		const reasoningPayload = mapLevelToOpenRouterReasoning(
			thinkingLevel,
			reasoningMode,
		);

		// BORD-236/BORD-326: Build workspace-scoped tools with RBAC enforcement,
		// closing over the current pageContext so tools can ground on what the
		// operator is viewing (e.g. draftMessage targeting the open conversation).
		const assistantTools = await buildAssistantTools(
			workspaceId,
			actorUserId,
			context,
		);

		// providerOptions carries opaque provider-specific settings. The SDK
		// types require JSON-value entries; we cast because the openrouter
		// provider accepts a structured `reasoning` payload that is otherwise
		// awkward to satisfy through the generic shape.
		const streamOptions: Parameters<typeof streamText>[0] = {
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
			tools: assistantTools,
			temperature: 0.7,
			abortSignal: request.signal,
			onFinish: async (completion) => {
				// Save assistant message to thread if threadId provided.
				// If the turn was tool-only (no text), synthesise a content
				// string from the tool calls so replay shows them — otherwise
				// the round-trip looks empty in the thread timeline.
				if (threadId) {
					let assistantContent = completion.text ?? "";
					if (!assistantContent) {
						const toolCalls: string[] = [];
						const steps = (
							completion as unknown as {
								steps?: Array<{
									toolCalls?: Array<{ toolName?: string }>;
								}>;
							}
						).steps;
						if (Array.isArray(steps)) {
							for (const step of steps) {
								if (Array.isArray(step.toolCalls)) {
									for (const tc of step.toolCalls) {
										if (tc?.toolName) toolCalls.push(tc.toolName);
									}
								}
							}
						}
						if (toolCalls.length > 0) {
							assistantContent = `(tool calls: ${toolCalls.join(", ")})`;
						}
					}

					// Extract reasoning_details from the completion for persistence.
					// The AI SDK v6 surfaces these via `completion.reasoning` (array of
					// parts with text + providerMetadata). We store the raw array so a
					// future turn can replay the encrypted/signed blocks verbatim.
					const reasoningDetails = extractReasoningDetails(completion);

					if (assistantContent) {
						await saveMessageDirect(threadId, workspaceId, {
							role: "assistant",
							content: assistantContent,
							input_tokens: completion.usage?.inputTokens ?? null,
							output_tokens: completion.usage?.outputTokens ?? null,
							reasoning_details: reasoningDetails,
						});
					}
				}

				// Record LLM usage telemetry (fail-open — won't break the stream)
				await recordLlmUsage(
					{
						workspaceId,
						source: "margaret",
						sourceRef: threadId || undefined,
						provider,
						model: modelRefStr,
						actorUserId,
						requestId: completion.response?.id ?? undefined,
					},
					{
						inputTokens: completion.usage?.inputTokens,
						outputTokens: completion.usage?.outputTokens,
						totalTokens: completion.usage?.totalTokens,
					},
					"success",
				);
			},
		};

		if (reasoningPayload) {
			// `providerOptions` is typed as `SharedV3ProviderOptions` which
			// constrains values to JSON primitives. The openrouter provider
			// accepts a nested `reasoning` object per its docs; we erase the
			// check with a targeted cast rather than loosening the whole call.
			(streamOptions as { providerOptions?: unknown }).providerOptions = {
				openrouter: { reasoning: reasoningPayload },
			};
		}

		const result = streamText(streamOptions);

		return result.toUIMessageStreamResponse({ sendReasoning: true });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[margaret] Error:", error);
		return NextResponse.json({ error: "internal_error" }, { status: 500 });
	}
}

/**
 * Pull a JSON-serialisable reasoning_details array off a streamText
 * completion. Shape varies by provider:
 *   - `completion.reasoning`       → array of { text, providerMetadata } parts (AI SDK v6)
 *   - `completion.reasoningText`   → flattened string (fallback)
 * We wrap plain strings in a normalised { type, text } envelope so the
 * column always stores an array.
 */
function extractReasoningDetails(completion: unknown): unknown[] | null {
	const c = completion as {
		reasoning?: unknown;
		reasoningText?: string;
	};
	if (Array.isArray(c.reasoning) && c.reasoning.length > 0) {
		return c.reasoning as unknown[];
	}
	if (typeof c.reasoningText === "string" && c.reasoningText.length > 0) {
		return [{ type: "reasoning.text", text: c.reasoningText }];
	}
	return null;
}

async function saveThreadMessage(
	threadId: string,
	message: { role: string; parts: { type: string; text?: string }[] },
	workspaceId: string,
) {
	const content = message.parts
		.filter(
			(p): p is { type: "text"; text: string } =>
				p.type === "text" && "text" in p && typeof p.text === "string",
		)
		.map((p) => p.text)
		.join("\n");

	if (!content) return;

	await saveMessageDirect(threadId, workspaceId, {
		role: message.role as "user" | "assistant" | "tool",
		content,
	});
}

async function saveMessageDirect(
	threadId: string,
	workspaceId: string,
	message: {
		role: "user" | "assistant" | "tool";
		content: string;
		tool_name?: string | null;
		tool_call_id?: string | null;
		input_tokens?: number | null;
		output_tokens?: number | null;
		reasoning_details?: unknown[] | null;
	},
) {
	try {
		const admin = createAdminClient();
		const { data: thread } = await admin
			.from("ai_threads")
			.select("id")
			.eq("id", threadId)
			.eq("workspace_id", workspaceId)
			.maybeSingle();

		if (!thread) {
			console.warn("[margaret] message save skipped: thread not found", {
				threadId,
				workspaceId,
			});
			return;
		}

		await admin.from("ai_thread_messages").insert({
			thread_id: threadId,
			role: message.role,
			content: message.content,
			tool_name: message.tool_name ?? null,
			tool_call_id: message.tool_call_id ?? null,
			input_tokens: message.input_tokens ?? null,
			output_tokens: message.output_tokens ?? null,
			// BORD-325: Preserve encrypted/signed reasoning blocks for tool-call
			// continuity on Claude + o-series. Column is nullable; pre-migration
			// writes will just drop this field at the DB layer.
			reasoning_details:
				(message.reasoning_details as unknown as never) ?? null,
		});

		// Update thread timestamp
		await admin
			.from("ai_threads")
			.update({ updated_at: new Date().toISOString() })
			.eq("id", threadId)
			.eq("workspace_id", workspaceId);
	} catch (error) {
		console.error("[margaret] Failed to save message:", error);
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
