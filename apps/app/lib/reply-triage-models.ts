/**
 * Models suggested for the "needs a reply" triage (Settings → Inbox). Any
 * OpenRouter text model can be picked; these are small, cheap models whose
 * reasoning can be switched off or kept minimal, so a yes/no answer comes back
 * quickly. Prices change: the picker shows live OpenRouter prices.
 */
export const REPLY_TRIAGE_RECOMMENDED_MODELS: ReadonlyArray<{
	readonly id: string;
	readonly note: string;
}> = [
	{
		id: "google/gemini-2.5-flash-lite",
		note: "Default. Small and cheap, multilingual, reasoning off.",
	},
	{
		id: "anthropic/claude-haiku-5.5",
		note: "Similar price, stronger model; reasoning switched off.",
	},
	{
		id: "openai/gpt-6-luna",
		note: "Similar price; reasoning switched off.",
	},
	{
		id: "google/gemma-4-26b-a4b-it",
		note: "About a third of the price; open model on many providers.",
	},
	{
		id: "meta-llama/llama-3.1-8b-instruct",
		note: "Cheapest; weaker outside English.",
	},
	{
		id: "typesafe/jev-router",
		note: "Router: picks a model per request, so price and speed vary.",
	},
];

/** Rough tokens for one classification: up to 5 messages in, a short JSON out. */
export const REPLY_TRIAGE_TOKENS_PER_CALL = { prompt: 450, completion: 30 };
