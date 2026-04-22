/**
 * LLM provider resolution — instantiate a Vercel AI SDK model from workspace config.
 */
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";
import type { LanguageModelV3 } from "@ai-sdk/provider";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";

export type LLMProvider = "openai" | "anthropic" | "openrouter" | "ollama" | "vllm";

/**
 * ReasoningMode — describes the axis along which a model accepts a reasoning
 * budget. `axis: 'effort'` maps to an OpenAI-style effort enum, `'max_tokens'`
 * to a budget integer, and `'both'` indicates either is accepted.
 * `default` is the suggested ThinkingLevel when the user picks "Auto".
 */
export type ReasoningMode =
	| null
	| {
			axis: "effort" | "max_tokens" | "both";
			default?: "fast" | "balanced" | "deep" | "off" | "auto";
	  };

/**
 * Strongly-typed model option with reasoning capability metadata.
 * The panel UI uses `reasoning === null` to disable the ThinkingLevel dropdown.
 */
export interface ModelOption {
	id: string;
	provider: LLMProvider;
	modelId: string;
	label: string;
	tier?: "premium" | "standard" | "fast";
	reasoning: ReasoningMode;
}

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
			const openrouter = createOpenRouter({
				apiKey,
				headers: {
					"HTTP-Referer": "https://switchbord.ai",
					"X-Title": "Switchbord",
				},
			});
			return openrouter(modelId) as unknown as LanguageModelV3;
		}

		case "ollama": {
			// Ollama exposes an OpenAI-compatible /v1 endpoint
			// apiKey encodes the baseUrl when provider is ollama (format: "baseUrl|optionalKey")
			// Fall back to localhost default if no baseUrl provided
			const baseUrl = apiKey && apiKey !== "ollama" && apiKey.startsWith("http")
				? apiKey
				: "http://localhost:11434";
			const ollama = createOpenAI({
				baseURL: `${baseUrl}/v1`,
				apiKey: "ollama", // Ollama doesn't require a real key
			});
			return ollama(modelId || "llama3.2");
		}

		case "vllm": {
			// vLLM exposes an OpenAI-compatible /v1 endpoint
			// apiKey field contains the actual API key (optional for local deployments)
			const vllmBaseUrl = "http://localhost:8000"; // Default; overridden by config
			const vllm = createOpenAI({
				baseURL: `${vllmBaseUrl}/v1`,
				apiKey: apiKey || "vllm",
			});
			return vllm(modelId);
		}

		default:
			throw new Error(`unsupported_llm_provider: ${provider}`);
	}
}

/**
 * Resolve model with full config object (supports baseUrl for self-hosted providers).
 */
export function resolveModelFromConfig(config: {
	provider: LLMProvider;
	model: string;
	apiKey?: string;
	baseUrl?: string;
}): LanguageModelV3 {
	switch (config.provider) {
		case "anthropic": {
			const client = createAnthropic({ apiKey: config.apiKey ?? "" });
			return client(config.model);
		}

		case "openai": {
			const client = createOpenAI({ apiKey: config.apiKey ?? "" });
			return client(config.model);
		}

		case "openrouter": {
			const openrouter = createOpenRouter({
				apiKey: config.apiKey ?? "",
				headers: {
					"HTTP-Referer": "https://switchbord.ai",
					"X-Title": "Switchbord",
				},
			});
			return openrouter(config.model) as unknown as LanguageModelV3;
		}

		case "ollama": {
			const baseUrl = config.baseUrl ?? "http://localhost:11434";
			const ollama = createOpenAI({
				baseURL: `${baseUrl}/v1`,
				apiKey: config.apiKey ?? "ollama",
			});
			return ollama(config.model || "llama3.2");
		}

		case "vllm": {
			const vllm = createOpenAI({
				baseURL: `${config.baseUrl ?? "http://localhost:8000"}/v1`,
				apiKey: config.apiKey ?? "vllm",
			});
			return vllm(config.model);
		}

		default:
			throw new Error(`unsupported_llm_provider: ${config.provider}`);
	}
}

/**
 * Curated first-party model catalogue with reasoning capability metadata.
 * The Margaret panel uses the OpenRouter catalogue for its combobox, but this
 * list is consulted server-side to decide what `reasoning` payload (if any)
 * to send with a streamText call. Models NOT in this list fall back to the
 * pattern-based `getReasoningModeForRef()` heuristic below.
 */
export const MODEL_OPTIONS: readonly ModelOption[] = [
	{
		id: "anthropic/claude-opus-4-5",
		provider: "anthropic",
		modelId: "claude-opus-4-5",
		label: "Claude Opus 4.5 (Anthropic)",
		tier: "premium",
		reasoning: { axis: "both", default: "balanced" },
	},
	{
		id: "anthropic/claude-sonnet-4-5",
		provider: "anthropic",
		modelId: "claude-sonnet-4-5",
		label: "Claude Sonnet 4.5 (Anthropic)",
		tier: "standard",
		reasoning: { axis: "both", default: "balanced" },
	},
	{
		id: "anthropic/claude-haiku-3-5",
		provider: "anthropic",
		modelId: "claude-haiku-3-5",
		label: "Claude Haiku 3.5 (Anthropic)",
		tier: "fast",
		reasoning: null,
	},
	{
		id: "openai/gpt-4o",
		provider: "openai",
		modelId: "gpt-4o",
		label: "GPT-4o (OpenAI)",
		tier: "standard",
		reasoning: null,
	},
	{
		id: "openai/gpt-4o-mini",
		provider: "openai",
		modelId: "gpt-4o-mini",
		label: "GPT-4o Mini (OpenAI)",
		tier: "fast",
		reasoning: null,
	},
	{
		id: "openai/gpt-5",
		provider: "openai",
		modelId: "gpt-5",
		label: "GPT-5 (OpenAI)",
		tier: "premium",
		reasoning: { axis: "effort", default: "balanced" },
	},
	{
		id: "openai/gpt-5-mini",
		provider: "openai",
		modelId: "gpt-5-mini",
		label: "GPT-5 Mini (OpenAI)",
		tier: "standard",
		reasoning: { axis: "effort", default: "balanced" },
	},
	{
		id: "openai/o1",
		provider: "openai",
		modelId: "o1",
		label: "o1 (OpenAI)",
		tier: "premium",
		reasoning: { axis: "effort", default: "balanced" },
	},
	{
		id: "openai/o3-mini",
		provider: "openai",
		modelId: "o3-mini",
		label: "o3-mini (OpenAI)",
		tier: "standard",
		reasoning: { axis: "effort", default: "balanced" },
	},
	{
		id: "openai/o4-mini",
		provider: "openai",
		modelId: "o4-mini",
		label: "o4-mini (OpenAI)",
		tier: "standard",
		reasoning: { axis: "effort", default: "balanced" },
	},
	{
		id: "google/gemini-2.5-pro",
		provider: "openrouter",
		modelId: "google/gemini-2.5-pro",
		label: "Gemini 2.5 Pro (Google)",
		tier: "premium",
		reasoning: { axis: "both", default: "balanced" },
	},
	{
		id: "google/gemini-2.5-flash",
		provider: "openrouter",
		modelId: "google/gemini-2.5-flash",
		label: "Gemini 2.5 Flash (Google)",
		tier: "fast",
		reasoning: { axis: "both", default: "balanced" },
	},
	{
		id: "deepseek/deepseek-r1",
		provider: "openrouter",
		modelId: "deepseek/deepseek-r1",
		label: "DeepSeek R1",
		tier: "standard",
		reasoning: { axis: "effort", default: "auto" },
	},
	{
		id: "openrouter/auto",
		provider: "openrouter",
		modelId: "openrouter/auto",
		label: "Auto (OpenRouter best)",
		tier: "standard",
		reasoning: null,
	},
];

/**
 * Look up a model's reasoning mode by its selector ref. The selector ref is
 * the string the user picked in the combobox — may be either a curated slug
 * (e.g. `openai/o1`) or a live OpenRouter slug (e.g. `openai/gpt-5-chat`).
 *
 * Strategy:
 * 1. Exact match against MODEL_OPTIONS.
 * 2. Pattern-based heuristic for known reasoning-capable families (prefix-match).
 * 3. Null (unknown → UI disables the control / server omits reasoning payload).
 */
export function getReasoningModeForRef(ref: string): ReasoningMode {
	if (!ref) return null;
	const exact = MODEL_OPTIONS.find((m) => m.id === ref);
	if (exact) return exact.reasoning;

	// Strip an "openrouter/" prefix if the client ref includes it.
	const normalised = ref.startsWith("openrouter/") ? ref.slice("openrouter/".length) : ref;

	// Pattern matrix — conservative. If unsure → null so the UI disables.
	const patterns: Array<{ re: RegExp; mode: ReasoningMode }> = [
		// Anthropic reasoning families
		{ re: /^anthropic\/claude-(?:opus|sonnet)-4(?:[.-]5)?/i, mode: { axis: "both", default: "balanced" } },
		{ re: /^anthropic\/claude-3[.-]7/i, mode: { axis: "both", default: "balanced" } },
		// OpenAI reasoning families
		{ re: /^openai\/gpt-5/i, mode: { axis: "effort", default: "balanced" } },
		{ re: /^openai\/o(?:1|3|4)(?:-mini)?$/i, mode: { axis: "effort", default: "balanced" } },
		// Google Gemini 2.5 / 3
		{ re: /^google\/gemini-2\.5/i, mode: { axis: "both", default: "balanced" } },
		{ re: /^google\/gemini-3/i, mode: { axis: "effort", default: "balanced" } },
		// DeepSeek R1
		{ re: /^deepseek\/deepseek-r1/i, mode: { axis: "effort", default: "auto" } },
		// xAI grok-3 / grok-4
		{ re: /^x-ai\/grok-[34]/i, mode: { axis: "effort", default: "balanced" } },
		// Qwen thinking variants
		{ re: /^qwen\/.*thinking/i, mode: { axis: "effort", default: "balanced" } },
		// Kimi K2 Thinking / MiniMax M2
		{ re: /^moonshot\/kimi-k2-thinking/i, mode: { axis: "both", default: "balanced" } },
		{ re: /^minimax\/minimax-m2/i, mode: { axis: "both", default: "balanced" } },
		// Z.ai GLM 4.5
		{ re: /^z-ai\/glm-4\.5/i, mode: { axis: "both", default: "balanced" } },
	];

	for (const { re, mode } of patterns) {
		if (re.test(normalised)) return mode;
	}

	return null;
}

/**
 * Convenience boolean for UI gating.
 */
export function supportsReasoning(ref: string): boolean {
	return getReasoningModeForRef(ref) !== null;
}

export function splitModelRef(ref: string): { provider: LLMProvider; modelId: string } {
	const slash = ref.indexOf("/");
	if (slash === -1) {
		throw new Error(`invalid_model_ref: ${ref}`);
	}
	const head = ref.slice(0, slash);
	// If the ref starts with a known @repo/ai provider, treat it as such.
	// Otherwise, assume it's a full OpenRouter slug like `google/gemini-2.5-pro`
	// and route via the openrouter provider so reasoning options flow through.
	const knownProviders: LLMProvider[] = ["openai", "anthropic", "openrouter", "ollama", "vllm"];
	if ((knownProviders as string[]).includes(head)) {
		return {
			provider: head as LLMProvider,
			modelId: ref.slice(slash + 1),
		};
	}
	return { provider: "openrouter", modelId: ref };
}
