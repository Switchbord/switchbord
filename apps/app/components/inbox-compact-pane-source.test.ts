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
		expect(text).toContain('aria-label={t("composer.template")}');
		expect(text).not.toMatch(/>\s*\{t\("composer\.freeform"\)\}\s*<\/Button>/);
		expect(text).not.toMatch(/>\s*\{t\("composer\.template"\)\}\s*<\/Button>/);
	});

	it("resolves every literal inbox.workspace-scoped t(...) call against en.json (regression: gbAgentDraftWithMeAction MISSING_MESSAGE)", () => {
		// inbox-workspace.tsx binds `const t = useTranslations("inbox.workspace")`
		// at the top of the component. Every literal `t("key")` / `t("a.b.key")`
		// call site must resolve under messages.inbox.workspace in en.json, or
		// next-intl throws MISSING_MESSAGE at render time (silent in prod builds,
		// visible only as a console error — e.g. the BORD-740 status-indicator
		// title regressed to a wrong-namespace bare key `gbAgentDraftWithMeAction`
		// instead of `drafts.gbAgentDraftWithMeAction` in #1472).
		const text = source();
		const callSitePattern = /\bt\(\s*"([a-zA-Z0-9_.]+)"/g;
		const keys = new Set<string>();
		for (const match of text.matchAll(callSitePattern)) {
			keys.add(match[1]);
		}
		expect(keys.size).toBeGreaterThan(50); // sanity: we actually scanned the file

		const messages = JSON.parse(
			readFileSync(join(__dirname, "..", "messages", "en.json"), "utf8"),
		) as Record<string, unknown>;
		const workspaceMessages = (
			messages as { inbox?: { workspace?: Record<string, unknown> } }
		).inbox?.workspace;
		expect(workspaceMessages).toBeTruthy();

		const resolves = (key: string): boolean => {
			let node: unknown = workspaceMessages;
			for (const segment of key.split(".")) {
				if (
					typeof node !== "object" ||
					node === null ||
					!(segment in (node as Record<string, unknown>))
				) {
					return false;
				}
				node = (node as Record<string, unknown>)[segment];
			}
			return typeof node === "string";
		};

		const unresolved = [...keys].filter((key) => !resolves(key));
		expect(unresolved).toEqual([]);
	});
});
