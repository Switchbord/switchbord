/**
 * Reasoning level control for Margaret — maps UI-level thinking presets onto
 * OpenRouter's `reasoning` request payload. Shared by the server (to build
 * `providerOptions.openrouter.reasoning`) and the client (to gate/disable
 * the ThinkingLevel dropdown).
 *
 * Research reference: /tmp/openrouter-reasoning-research.md §1 + §5.
 */

import type { ReasoningMode } from "./providers";

/**
 * User-facing thinking levels. 'auto' is the sentinel "let the model
 * provider's default apply" (i.e. omit the reasoning key entirely).
 */
export type ThinkingLevel = "auto" | "off" | "fast" | "balanced" | "deep";

export const THINKING_LEVELS: readonly ThinkingLevel[] = [
	"auto",
	"off",
	"fast",
	"balanced",
	"deep",
];

/**
 * Human labels for rendering.
 */
export const MODEL_LABEL: Record<ThinkingLevel, string> = {
	auto: "Auto",
	off: "Off",
	fast: "Fast",
	balanced: "Balanced",
	deep: "Deep",
};

/**
 * Per-level effort tokens for OpenRouter.
 * (minimal, low, medium, high, xhigh — we expose low/medium/high via UI.)
 */
const EFFORT_MAP: Record<Exclude<ThinkingLevel, "auto" | "off">, "low" | "medium" | "high"> = {
	fast: "low",
	balanced: "medium",
	deep: "high",
};

/**
 * Token budgets for models that only take an explicit `max_tokens` axis.
 * Chosen via ~0.2 / 0.5 / 0.8 ratio of a 20k default cap, clamped above
 * Anthropic's 1024 minimum.
 */
const BUDGET_MAP: Record<Exclude<ThinkingLevel, "auto" | "off">, number> = {
	fast: 1024,
	balanced: 4096,
	deep: 16384,
};

/**
 * Translate a (level, mode) pair into an OpenRouter reasoning request
 * object, or `undefined` if nothing should be sent.
 *
 * - level='auto' and mode=null → undefined (no reasoning param)
 * - level='off' → { effort: 'none' }
 * - level='fast'|'balanced'|'deep' → { effort: low|medium|high } when the
 *   model supports effort, else { max_tokens: ... }
 */
export function mapLevelToOpenRouterReasoning(
	level: ThinkingLevel | undefined,
	mode: ReasoningMode,
): Record<string, unknown> | undefined {
	if (!mode) return undefined;
	const resolved: ThinkingLevel = level ?? "auto";
	if (resolved === "auto") return undefined;
	if (resolved === "off") return { effort: "none" };

	if (mode.axis === "effort" || mode.axis === "both") {
		return { effort: EFFORT_MAP[resolved] };
	}

	// mode.axis === 'max_tokens'
	return { max_tokens: BUDGET_MAP[resolved] };
}
