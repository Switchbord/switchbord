/**
 * BORD-215 Phase 1: unit tests for cost computation + pricing fallback.
 *
 * These cover the pure helpers (no Supabase mock needed). The
 * recordLlmUsageWithCost integration-level path is exercised separately
 * because it depends on the database adapter.
 */

import { describe, expect, it } from "vitest";
import { computeCostUsd } from "../observability";

describe("computeCostUsd (BORD-215)", () => {
	it("returns null when pricing is unknown", () => {
		expect(computeCostUsd(1000, 2000, null)).toBeNull();
		expect(computeCostUsd(1000, 2000, undefined)).toBeNull();
	});

	it("computes cost in USD from per-million rates", () => {
		// Sonnet-style rates: $3/MTok input, $15/MTok output
		const cost = computeCostUsd(1_000_000, 1_000_000, {
			inputCostPerMtok: 3,
			outputCostPerMtok: 15,
		});
		// 1M × $3 + 1M × $15 = $18
		expect(cost).toBeCloseTo(18, 6);
	});

	it("handles small fractional costs with 6dp precision", () => {
		// 100 input tokens × $0.15/MTok = $0.000015
		const cost = computeCostUsd(100, 0, {
			inputCostPerMtok: 0.15,
			outputCostPerMtok: 0.6,
		});
		expect(cost).toBeCloseTo(0.000015, 6);
	});

	it("zero tokens → zero cost (not null)", () => {
		const cost = computeCostUsd(0, 0, {
			inputCostPerMtok: 3,
			outputCostPerMtok: 15,
		});
		expect(cost).toBe(0);
	});

	it("rounds to 6 decimal places (numeric(12,6) column precision)", () => {
		// Force an irrational-ish ratio
		const cost = computeCostUsd(1, 1, {
			inputCostPerMtok: 1.234567890123,
			outputCostPerMtok: 9.876543210987,
		});
		expect(cost).not.toBeNull();
		if (cost !== null) {
			// Rounded to 6dp means at most 6 significant digits after the point.
			const rounded = Math.round(cost * 1_000_000) / 1_000_000;
			expect(cost).toBe(rounded);
		}
	});
});
