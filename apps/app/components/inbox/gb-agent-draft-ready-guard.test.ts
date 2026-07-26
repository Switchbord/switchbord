import { describe, expect, it } from "vitest";

// BORD-1001 follow-up: the "generation already settled to final" overwrite hole.
//
// cancelGbAgentDraftRun only cancels a run whose status === "streaming". A
// Draft-with-me run that had ALREADY settled to `final` before the operator's
// first keystroke slips past it, and the ready-effect in
// gb-agent-draft-with-me-action.tsx then calls onDraftReady →
// handleDraftWithMeReady → storeDraft(cid, body), overwriting the operator's
// text even though the conversation is now auto-paused.
//
// The guard is a per-conversation "typed since this run started" flag:
//   - reset by handleDraftWithMeStart (an explicit new request re-opens the
//     composer to that run's result — typing GUIDANCE before clicking is the
//     normal flow and must not block the answer)
//   - set by the composer onChange when the operator types non-empty text
//   - checked by handleDraftWithMeReady before it writes the composer
//
// This models that state machine so the invariant is locked independently of
// the 6.3k-line component.
const makeTypedSinceStartTracker = () => {
	const typed: Record<string, boolean> = {};
	return {
		onDraftStart: (cid: string) => {
			typed[cid] = false;
		},
		onComposerChange: (cid: string, text: string) => {
			if (text.trim()) typed[cid] = true;
		},
		/** Mirrors handleDraftWithMeReady's guard: true = write the composer. */
		mayWriteComposer: (cid: string) => !typed[cid],
	};
};

describe("Draft-with-me ready guard (BORD-1001)", () => {
	it("blocks the ready body when the operator typed after the run started", () => {
		const t = makeTypedSinceStartTracker();
		t.onDraftStart("conv-1");
		// Run is in flight; operator gives up waiting and writes their own reply.
		t.onComposerChange("conv-1", "Ci penso io, grazie");
		expect(t.mayWriteComposer("conv-1")).toBe(false);
	});

	it("still delivers the body when the operator typed guidance BEFORE clicking", () => {
		const t = makeTypedSinceStartTracker();
		// Draft-with-me's normal flow: type guidance, then click. The click resets
		// the flag, so the generated answer is allowed to replace the guidance.
		t.onComposerChange("conv-1", "mention the 10% discount");
		t.onDraftStart("conv-1");
		expect(t.mayWriteComposer("conv-1")).toBe(true);
	});

	it("delivers the body when the operator never typed at all", () => {
		const t = makeTypedSinceStartTracker();
		t.onDraftStart("conv-1");
		expect(t.mayWriteComposer("conv-1")).toBe(true);
	});

	it("treats whitespace-only input as not typing", () => {
		const t = makeTypedSinceStartTracker();
		t.onDraftStart("conv-1");
		t.onComposerChange("conv-1", "   \n\t");
		expect(t.mayWriteComposer("conv-1")).toBe(true);
	});

	it("is scoped per conversation — typing in one does not block another", () => {
		const t = makeTypedSinceStartTracker();
		t.onDraftStart("conv-1");
		t.onDraftStart("conv-2");
		t.onComposerChange("conv-1", "operator reply");
		expect(t.mayWriteComposer("conv-1")).toBe(false);
		expect(t.mayWriteComposer("conv-2")).toBe(true);
	});

	it("a NEW explicit request after typing re-opens the composer", () => {
		const t = makeTypedSinceStartTracker();
		t.onDraftStart("conv-1");
		t.onComposerChange("conv-1", "my own text");
		expect(t.mayWriteComposer("conv-1")).toBe(false);
		// Operator changes their mind and clicks Draft-with-me again.
		t.onDraftStart("conv-1");
		expect(t.mayWriteComposer("conv-1")).toBe(true);
	});

	it("blocks a body that arrives on a conversation with no run start recorded", () => {
		// Defensive: operator typed, no start ever fired for this conversation.
		const t = makeTypedSinceStartTracker();
		t.onComposerChange("conv-1", "operator text");
		expect(t.mayWriteComposer("conv-1")).toBe(false);
	});
});
