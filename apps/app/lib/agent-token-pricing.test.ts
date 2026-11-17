// BORD-1105: the agent executions panel kept its own inline per-1k-token price
// table. The prices now live in one typed config module; the numbers are
// pinned here so a change to them is deliberate.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
	AGENT_TOKEN_PRICES_USD_PER_1K,
	DEFAULT_AGENT_PRICING_PROVIDER,
	estimateAgentTokenCostUsd,
} from "./agent-token-pricing";

describe("agent token pricing config", () => {
	it("keeps the panel's previous per-1k-token USD prices", () => {
		expect(AGENT_TOKEN_PRICES_USD_PER_1K).toEqual({
			anthropic: { input: 0.003, output: 0.015 },
			openai: { input: 0.0025, output: 0.01 },
			openrouter: { input: 0.003, output: 0.015 },
		});
		expect(DEFAULT_AGENT_PRICING_PROVIDER).toBe("openrouter");
	});

	it("estimates cost per 1k input and output tokens", () => {
		expect(estimateAgentTokenCostUsd(1000, 1000, "anthropic")).toBeCloseTo(
			0.018,
			10,
		);
		expect(estimateAgentTokenCostUsd(2000, 500, "openai")).toBeCloseTo(
			0.01,
			10,
		);
		expect(estimateAgentTokenCostUsd(0, 0)).toBe(0);
	});

	it("uses the openrouter prices by default and for unknown providers", () => {
		const expected = (1500 / 1000) * 0.003 + (300 / 1000) * 0.015;
		expect(estimateAgentTokenCostUsd(1500, 300)).toBeCloseTo(expected, 10);
		expect(estimateAgentTokenCostUsd(1500, 300, "mistral")).toBeCloseTo(
			expected,
			10,
		);
	});

	it("is the only price table the agent executions panel uses", () => {
		const panel = readFileSync(
			path.resolve(
				import.meta.dirname,
				"../components/agent-executions-panel.tsx",
			),
			"utf8",
		);
		expect(panel).toContain('from "@/lib/agent-token-pricing"');
		expect(panel).not.toMatch(/input:\s*0\.\d+/);
	});
});
