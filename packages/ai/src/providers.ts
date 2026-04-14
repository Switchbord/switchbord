/**
 * LLM provider resolution — instantiate a Vercel AI SDK model from workspace config.
 */
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModelV3 } from "@ai-sdk/provider";

export type LLMProvider = "openai" | "anthropic" | "openrouter";

/**
 * Resolves a Vercel AI SDK LanguageModel instance.
 */
export function resolveModel(
	provider: LLMProvider,
	modelId: string,
	apiKey: string,
): LanguageModelV3 {
	switch (provider) {
		case "anthropic": {
			const client = createAnthropic({ apiKey });
			return client(modelId);
		}

		case "openai": {
			const client = createOpenAI({ apiKey });
			return client(modelId);
		}

		case "openrouter": {
			const openrouter = createOpenAI({
				baseURL: "https://openrouter.ai/api/v1",
				apiKey,
				headers: {
					"HTTP-Referer": "https://switchbord.ai",
					"X-Title": "Switchbord",
				},
			});
			return openrouter(modelId);
		}

		default:
			throw new Error(`unsupported_llm_provider: ${provider}`);
	}
}

export const MODEL_OPTIONS = [
	{ value: "anthropic/claude-opus-4-5", label: "Claude Opus 4.5 (Anthropic)", tier: "premium" as const },
	{ value: "anthropic/claude-sonnet-4-5", label: "Claude Sonnet 4.5 (Anthropic)", tier: "standard" as const },
	{ value: "anthropic/claude-haiku-3-5", label: "Claude Haiku 3.5 (Anthropic)", tier: "fast" as const },
	{ value: "openai/gpt-4o", label: "GPT-4o (OpenAI)", tier: "standard" as const },
	{ value: "openai/gpt-4o-mini", label: "GPT-4o Mini (OpenAI)", tier: "fast" as const },
	{ value: "openai/o1", label: "o1 (OpenAI)", tier: "premium" as const },
	{ value: "openrouter/auto", label: "Auto (OpenRouter best)", tier: "standard" as const },
] as const;

export function splitModelRef(ref: string): { provider: LLMProvider; modelId: string } {
	const slash = ref.indexOf("/");
	if (slash === -1) {
		throw new Error(`invalid_model_ref: ${ref}`);
	}
	return {
		provider: ref.slice(0, slash) as LLMProvider,
		modelId: ref.slice(slash + 1),
	};
}
