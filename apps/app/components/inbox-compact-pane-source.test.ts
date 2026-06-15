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

	it("removes the manual GB-Agent draft reply button from the composer", () => {
		expect(source()).not.toContain("<GbAgentDraftRunAction");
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
