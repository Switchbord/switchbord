import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const source = () =>
	readFileSync(join(__dirname, "inbox-workspace.tsx"), "utf8");

describe("compact inbox chat pane source contracts", () => {
	it("does not render the workspace-level Stop AI control", () => {
		expect(source()).not.toContain("STOP AI");
		expect(source()).not.toContain("stopAiResponses");
	});

	it("keeps customer presence inline with the phone number instead of a second header row", () => {
		const text = source();
		expect(text).toContain("selectedConversationSubtitlePrefix");
		expect(text).toContain("showDot={false}");
		expect(text).not.toContain(
			"<PresenceIndicator\n\t\t\t\t\t\t\t\t\t\t\tlastSeenAt",
		);
	});

<<<<<<< HEAD
	it("collapses the composer AI triggers to a single Draft with me button (no inline run action, no compact duplicate)", () => {
		// The composer used to mount THREE AI triggers: the full
		// GbAgentDraftWithMeAction pill, the inline GbAgentDraftRunAction
		// (BORD-737 BotMessageSquare on the textarea's right edge, wired with the
		// BORD-738 outcomeSignal), and a second `compact` GbAgentDraftWithMeAction
		// in the send-mode button cluster. Operators asked for ONE AI button in
		// the composer, so the inline run action and the compact duplicate were
		// retired — the single full "Draft with me" pill (which owns its own
		// streaming lifecycle and sends the full chat context to GB-Agent) is the
		// only AI trigger that survives.
		const text = source();
		// Inline run-action trigger + its BORD-738 outcome wiring are gone.
		expect(text).not.toContain("<GbAgentDraftRunAction");
		expect(text).not.toContain("outcomeSignal={connectorDraftOutcome}");
		expect(text).not.toContain("connectorDraftOutcome");
		// The `compact` GbAgentDraftWithMeAction in the send cluster is gone, so
		// `compact` no longer appears as a prop on the action.
		expect(text).not.toContain("compact\n");
		// Exactly one Draft with me trigger remains.
		expect(text.match(/<GbAgentDraftWithMeAction/g) ?? []).toHaveLength(1);
	});

	it("uses icon-only composer send-mode buttons for freeform and template, with the single Draft with me pill above the textarea", () => {
		const text = source();
		expect(text).toContain('aria-label={t("composer.freeform")}');
		expect(text).toContain("<GbAgentDraftWithMeAction");
=======
	it("renders the GB-Agent draft run action in the composer with BORD-737 Mode A placement and BORD-738 lifecycle wiring", () => {
		// BORD-737 reinstated the manual draft trigger on the composer's right
		// edge as the BotMessageSquare button. BORD-738 layered client-side
		// lifecycle UX onto that same trigger (enqueue ack, Supabase Broadcast
		// completion/failure subscription via outcomeSignal, a 60s client timeout,
		// and a dedupe-safe retry affordance). Both must survive: the trigger is
		// mounted in the composer AND wired with the outcome signal.
		const text = source();
		expect(text).toContain("<GbAgentDraftRunAction");
		expect(text).toContain("outcomeSignal={connectorDraftOutcome}");
	});

	it("uses icon-only composer send-mode buttons for freeform, draft-with-me, and template", () => {
		const text = source();
		expect(text).toContain('aria-label={t("composer.freeform")}');
		expect(text).toContain("<GbAgentDraftWithMeAction");
		expect(text).toContain("compact");
>>>>>>> bord-818-proactive-draft
		expect(text).toContain('aria-label={t("composer.template")}');
		expect(text).not.toMatch(/>\s*\{t\("composer\.freeform"\)\}\s*<\/Button>/);
		expect(text).not.toMatch(/>\s*\{t\("composer\.template"\)\}\s*<\/Button>/);
	});
});
