import { describe, expect, it } from "vitest";
import {
	getReasoningModeForRef,
	MODEL_OPTIONS,
	supportsReasoning,
} from "./providers";
import { mapLevelToOpenRouterReasoning } from "./reasoning";

describe("getReasoningModeForRef", () => {
	it("returns the curated mode for known ids", () => {
		expect(getReasoningModeForRef("anthropic/claude-sonnet-4-5")).toEqual({
			axis: "both",
			default: "balanced",
		});
		expect(getReasoningModeForRef("openai/gpt-5")).toEqual({
			axis: "effort",
			default: "balanced",
		});
		expect(getReasoningModeForRef("openai/gpt-4o")).toBeNull();
	});

	it("matches reasoning families by pattern when not in the curated list", () => {
		expect(getReasoningModeForRef("anthropic/claude-opus-4.5")).toEqual({
			axis: "both",
			default: "balanced",
		});
		expect(getReasoningModeForRef("openai/gpt-5-chat")).toEqual({
			axis: "effort",
			default: "balanced",
		});
		expect(getReasoningModeForRef("google/gemini-2.5-pro")).toEqual({
			axis: "both",
			default: "balanced",
		});
		expect(getReasoningModeForRef("deepseek/deepseek-r1")).toEqual({
			axis: "effort",
			default: "auto",
		});
	});

	it("strips openrouter/ prefix before matching", () => {
		expect(getReasoningModeForRef("openrouter/anthropic/claude-sonnet-4.5"))
			.toEqual({ axis: "both", default: "balanced" });
	});

	it("returns null for unknown or non-reasoning models", () => {
		expect(getReasoningModeForRef("mistralai/mistral-small")).toBeNull();
		expect(getReasoningModeForRef("anthropic/claude-haiku-3-5")).toBeNull();
		expect(getReasoningModeForRef("")).toBeNull();
	});
});

describe("supportsReasoning", () => {
	it("is a boolean convenience wrapper", () => {
		expect(supportsReasoning("openai/o1")).toBe(true);
		expect(supportsReasoning("openai/gpt-4o")).toBe(true === false); // false
	});
});

describe("mapLevelToOpenRouterReasoning", () => {
	const effortMode = { axis: "effort" as const, default: "balanced" as const };
	const bothMode = { axis: "both" as const, default: "balanced" as const };
	const budgetMode = { axis: "max_tokens" as const };

	it("returns undefined when the model has no reasoning", () => {
		expect(mapLevelToOpenRouterReasoning("balanced", null)).toBeUndefined();
		expect(mapLevelToOpenRouterReasoning(undefined, null)).toBeUndefined();
	});

	it("returns undefined for 'auto' (model default applies)", () => {
		expect(mapLevelToOpenRouterReasoning("auto", effortMode)).toBeUndefined();
		expect(mapLevelToOpenRouterReasoning(undefined, effortMode)).toBeUndefined();
	});

	it("maps 'off' to effort:none regardless of axis", () => {
		expect(mapLevelToOpenRouterReasoning("off", effortMode)).toEqual({
			effort: "none",
		});
		expect(mapLevelToOpenRouterReasoning("off", budgetMode)).toEqual({
			effort: "none",
		});
	});

	it("maps fast/balanced/deep to low/medium/high effort when supported", () => {
		expect(mapLevelToOpenRouterReasoning("fast", effortMode)).toEqual({
			effort: "low",
		});
		expect(mapLevelToOpenRouterReasoning("balanced", bothMode)).toEqual({
			effort: "medium",
		});
		expect(mapLevelToOpenRouterReasoning("deep", effortMode)).toEqual({
			effort: "high",
		});
	});

	it("falls back to max_tokens budget on budget-only modes", () => {
		expect(mapLevelToOpenRouterReasoning("fast", budgetMode)).toEqual({
			max_tokens: 1024,
		});
		expect(mapLevelToOpenRouterReasoning("balanced", budgetMode)).toEqual({
			max_tokens: 4096,
		});
		expect(mapLevelToOpenRouterReasoning("deep", budgetMode)).toEqual({
			max_tokens: 16384,
		});
	});
});

describe("MODEL_OPTIONS", () => {
	it("includes the expected reasoning-capable models", () => {
		const ids = MODEL_OPTIONS.map((m) => m.id);
		expect(ids).toContain("anthropic/claude-sonnet-4-5");
		expect(ids).toContain("openai/gpt-5");
		expect(ids).toContain("openai/o1");
		expect(ids).toContain("google/gemini-2.5-pro");
		expect(ids).toContain("deepseek/deepseek-r1");
	});

	it("leaves non-reasoning models with reasoning:null", () => {
		const gpt4o = MODEL_OPTIONS.find((m) => m.id === "openai/gpt-4o");
		expect(gpt4o?.reasoning).toBeNull();
		const haiku = MODEL_OPTIONS.find((m) => m.id === "anthropic/claude-haiku-3-5");
		expect(haiku?.reasoning).toBeNull();
	});
});
