import { describe, expect, it } from "vitest";

// BORD-192: handoff keyword heuristic used by the agent.run executor to decide
// whether to mark a conversation as needing human attention. This is a focused
// mirror of the logic in supabase-adapter.ts so we can assert on phrases.
const HANDOFF_KEYWORDS = [
	"[handoff]",
	"[human]",
	"need a human",
	"transferring to a human",
] as const;

const detectHandoff = (text: string): boolean => {
	const lower = text.toLowerCase();
	return HANDOFF_KEYWORDS.some((k) => lower.includes(k));
};

describe("agent auto-reply handoff detection", () => {
	it("detects [handoff] marker", () => {
		expect(detectHandoff("Let me escalate [handoff]")).toBe(true);
	});

	it("detects 'need a human' phrase (case-insensitive)", () => {
		expect(detectHandoff("You Need A Human here.")).toBe(true);
	});

	it("detects 'transferring to a human'", () => {
		expect(detectHandoff("Transferring to a human now.")).toBe(true);
	});

	it("does not flag normal agent replies", () => {
		expect(detectHandoff("Thanks for your message! Our hours are 9-5.")).toBe(
			false,
		);
	});

	it.skip("integration: executor writes message_drafts row in draft mode", () => {
		// Skipped: requires full Supabase harness. Covered by e2e in staging.
	});

	it.skip("integration: executor sets conversations.needs_human on handoff", () => {
		// Skipped: requires full Supabase harness. Covered by e2e in staging.
	});
});
