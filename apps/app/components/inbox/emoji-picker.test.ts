import { describe, expect, it } from "vitest";
import {
	EMOJI_CATEGORIES,
	EMOJI_TOTAL,
	RECENTS_LIMIT,
	searchEmojis,
} from "./emoji-data";
import { updateRecents } from "./emoji-picker";

describe("emoji catalogue invariants", () => {
	it("has all 9 categories in canonical order", () => {
		expect(EMOJI_CATEGORIES.map((c) => c.id)).toEqual([
			"smileys",
			"people",
			"animals",
			"food",
			"activities",
			"travel",
			"objects",
			"symbols",
			"flags",
		]);
	});

	it("has at least 600 curated emoji across categories", () => {
		// Sanity floor — if someone trims accidentally the test catches it.
		expect(EMOJI_TOTAL).toBeGreaterThanOrEqual(600);
	});

	it("every entry has a non-empty char and at least one keyword", () => {
		for (const cat of EMOJI_CATEGORIES) {
			for (const entry of cat.emojis) {
				expect(entry.char.length).toBeGreaterThan(0);
				expect(entry.keywords.length).toBeGreaterThan(0);
				for (const kw of entry.keywords) {
					expect(kw).toBe(kw.toLowerCase());
				}
			}
		}
	});

	it("does not duplicate the same emoji within a category", () => {
		for (const cat of EMOJI_CATEGORIES) {
			const seen = new Set<string>();
			for (const entry of cat.emojis) {
				expect(seen.has(entry.char), `dup in ${cat.id}: ${entry.char}`).toBe(
					false,
				);
				seen.add(entry.char);
			}
		}
	});
});

describe("searchEmojis", () => {
	it("returns [] for empty/whitespace queries", () => {
		expect(searchEmojis("")).toEqual([]);
		expect(searchEmojis("   ")).toEqual([]);
	});

	it("matches by name token", () => {
		const r = searchEmojis("cat");
		// Should find at least one cat emoji
		expect(r.length).toBeGreaterThan(0);
		expect(r.some((e) => e.char === "🐱")).toBe(true);
	});

	it("matches by keyword (case-insensitive, substring)", () => {
		const r = searchEmojis("LOL");
		expect(r.some((e) => e.char === "🤣" || e.char === "😂")).toBe(true);
	});

	it("requires every term to match (AND semantics)", () => {
		// "blue heart" should match the blue heart, not red/green/etc.
		const r = searchEmojis("blue heart");
		expect(r.some((e) => e.char === "💙")).toBe(true);
		// red heart should not appear because 'blue' doesn't match it
		expect(r.some((e) => e.char === "❤️")).toBe(false);
	});

	it("respects the limit parameter", () => {
		const r = searchEmojis("a", 5);
		expect(r.length).toBeLessThanOrEqual(5);
	});

	it("returns [] when no results match", () => {
		expect(searchEmojis("xxxnotanemojixxx")).toEqual([]);
	});
});

describe("updateRecents", () => {
	it("prepends a new emoji", () => {
		expect(updateRecents([], "🎉")).toEqual(["🎉"]);
		expect(updateRecents(["😀"], "🎉")).toEqual(["🎉", "😀"]);
	});

	it("dedupes an existing emoji to the front", () => {
		expect(updateRecents(["😀", "🎉", "🔥"], "🎉")).toEqual(["🎉", "😀", "🔥"]);
	});

	it("caps the list at RECENTS_LIMIT", () => {
		const seed = Array.from({ length: RECENTS_LIMIT + 5 }, (_, i) =>
			String.fromCodePoint(0x1f600 + i),
		);
		const result = updateRecents(seed, "🆕");
		expect(result.length).toBe(RECENTS_LIMIT);
		expect(result[0]).toBe("🆕");
	});

	it("does not mutate the input array", () => {
		const seed = ["😀", "🎉"];
		updateRecents(seed, "🔥");
		expect(seed).toEqual(["😀", "🎉"]);
	});
});
