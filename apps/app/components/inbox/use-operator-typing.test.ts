import { describe, expect, it } from "vitest";
import {
	pruneExpiredTypers,
	shouldBroadcastTyping,
} from "./use-operator-typing";

describe("shouldBroadcastTyping", () => {
	it("always fires on the first keypress", () => {
		expect(shouldBroadcastTyping(1_000, null)).toBe(true);
	});
	it("suppresses within the debounce window", () => {
		expect(shouldBroadcastTyping(1_200, 1_000, 1_500)).toBe(false);
		expect(shouldBroadcastTyping(1_499, 0, 1_500)).toBe(false);
	});
	it("fires again at/after the debounce boundary", () => {
		expect(shouldBroadcastTyping(2_500, 1_000, 1_500)).toBe(true);
	});
});

describe("pruneExpiredTypers", () => {
	it("drops entries whose startedAt is outside the window", () => {
		const typers = new Map([
			["a", { startedAt: 1_000, operatorId: "a", operatorName: "A" }],
			["b", { startedAt: 5_000, operatorId: "b", operatorName: "B" }],
		]);
		const pruned = pruneExpiredTypers(typers, 5_500, 3_000);
		expect(pruned.has("a")).toBe(false);
		expect(pruned.has("b")).toBe(true);
	});

	it("returns an empty map when all typers have expired", () => {
		const typers = new Map([
			["a", { startedAt: 0, operatorId: "a", operatorName: "A" }],
		]);
		const pruned = pruneExpiredTypers(typers, 100_000, 3_000);
		expect(pruned.size).toBe(0);
	});
});
