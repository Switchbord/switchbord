import { describe, expect, it } from "vitest";
import { shouldClearComposerOnRobotPause } from "./inbox-workspace-helpers";

// BORD-1001: the composer-clear decision on a Pause Robot transition.
//
// Button path  → clearing an untouched AI seed is correct (Full STOP should
//                leave the composer clean of AI flood).
// Typing path  → preserveComposer, so the operator's keystrokes are NEVER
//                wiped, even when they still byte-match an AI seed.
describe("shouldClearComposerOnRobotPause", () => {
	describe("button path (preserveComposer not set)", () => {
		it("clears an untouched seeded draft (composer === seededContent)", () => {
			expect(
				shouldClearComposerOnRobotPause({
					currentDraft: "AI suggested reply",
					seededContent: "AI suggested reply",
					seedBody: null,
				}),
			).toBe(true);
		});

		it("clears an untouched composer seed (composer === seed.body)", () => {
			expect(
				shouldClearComposerOnRobotPause({
					currentDraft: "AI suggested reply",
					seededContent: null,
					seedBody: "AI suggested reply",
				}),
			).toBe(true);
		});

		it("keeps operator-edited text that diverged from the seed", () => {
			expect(
				shouldClearComposerOnRobotPause({
					currentDraft: "AI suggested reply — but let me rephrase",
					seededContent: "AI suggested reply",
					seedBody: "AI suggested reply",
				}),
			).toBe(false);
		});

		it("keeps text when there is no seed at all", () => {
			expect(
				shouldClearComposerOnRobotPause({
					currentDraft: "purely operator text",
					seededContent: null,
					seedBody: null,
				}),
			).toBe(false);
		});

		it("never clears on an empty seed with empty draft (no false positive)", () => {
			expect(
				shouldClearComposerOnRobotPause({
					currentDraft: "",
					seededContent: "",
					seedBody: "",
				}),
			).toBe(false);
		});
	});

	describe("composer auto-pause path (preserveComposer: true)", () => {
		it("NEVER clears, even when the composer still byte-matches the seed", () => {
			// This is the load-bearing case: auto-pause fires on the first
			// keystroke, and React state may not have propagated yet, so the
			// composer can still read as the seed. Clearing here would delete the
			// operator's keystroke — the exact bug auto-pause prevents.
			expect(
				shouldClearComposerOnRobotPause({
					preserveComposer: true,
					currentDraft: "AI suggested reply",
					seededContent: "AI suggested reply",
					seedBody: "AI suggested reply",
				}),
			).toBe(false);
		});

		it("NEVER clears operator-authored text", () => {
			expect(
				shouldClearComposerOnRobotPause({
					preserveComposer: true,
					currentDraft: "Ciao, ti rispondo io",
					seededContent: null,
					seedBody: null,
				}),
			).toBe(false);
		});

		it("NEVER clears a single keystroke", () => {
			expect(
				shouldClearComposerOnRobotPause({
					preserveComposer: true,
					currentDraft: "C",
					seededContent: "AI suggested reply",
					seedBody: "AI suggested reply",
				}),
			).toBe(false);
		});
	});
});
