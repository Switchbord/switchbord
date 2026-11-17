/**
 * Approximate LLM token prices for the agent executions panel (BORD-1105).
 *
 * One typed table instead of the panel's inline constants. These are
 * provider-level estimates in USD per 1,000 tokens, not per-model prices:
 * anthropic/openrouter match a Sonnet-class model ($3 / $15 per 1M tokens),
 * openai matches GPT-4o ($2.50 / $10 per 1M tokens). Billing-grade cost comes
 * from the per-model llm_model_pricing table (llm_usage_events.cost_usd, see
 * packages/ai/src/observability.ts), which this display estimate does not
 * read.
 */

export type AgentPricingProvider = "anthropic" | "openai" | "openrouter";

export interface TokenPriceUsdPer1k {
	readonly input: number;
	readonly output: number;
}

export const AGENT_TOKEN_PRICES_USD_PER_1K = {
	anthropic: { input: 0.003, output: 0.015 },
	openai: { input: 0.0025, output: 0.01 },
	openrouter: { input: 0.003, output: 0.015 },
} as const satisfies Record<AgentPricingProvider, TokenPriceUsdPer1k>;

export const DEFAULT_AGENT_PRICING_PROVIDER: AgentPricingProvider =
	"openrouter";

const isPricingProvider = (
	provider: string,
): provider is AgentPricingProvider =>
	Object.hasOwn(AGENT_TOKEN_PRICES_USD_PER_1K, provider);

/**
 * Estimated USD cost of a token count. Unknown providers use the default
 * (openrouter) prices, as the panel always did.
 */
export const estimateAgentTokenCostUsd = (
	inputTokens: number,
	outputTokens: number,
	provider: string = DEFAULT_AGENT_PRICING_PROVIDER,
): number => {
	const prices =
		AGENT_TOKEN_PRICES_USD_PER_1K[
			isPricingProvider(provider) ? provider : DEFAULT_AGENT_PRICING_PROVIDER
		];
	return (
		(inputTokens / 1000) * prices.input + (outputTokens / 1000) * prices.output
	);
};
