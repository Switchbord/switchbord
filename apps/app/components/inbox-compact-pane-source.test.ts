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
		expect(text).toContain('aria-label={t("composer.template")}');
		expect(text).not.toMatch(/>\s*\{t\("composer\.freeform"\)\}\s*<\/Button>/);
		expect(text).not.toMatch(/>\s*\{t\("composer\.template"\)\}\s*<\/Button>/);
	});
});
