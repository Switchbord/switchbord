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

	it("hides the legacy green AI draft review card unless its kill-switch flag is enabled", () => {
		const text = source();
		expect(text).toContain(
			'useFeatureFlag(\n		"inbox.gbAgentDraftReviewCard",\n	)',
		);
		expect(text).toContain(
			"() => (draftReviewCardFeatureFlagEnabled ? selectedPendingDrafts : [])",
		);
		expect(text).toContain("{visiblePendingDrafts.length > 0 ? (");
		expect(text).toContain("{visiblePendingDrafts.map((draft) => {");
		expect(text).not.toContain("{pendingDrafts.length > 0 ? (");
		expect(text).not.toContain("{pendingDrafts.map((draft) => {");
	});

	it("uses normal composer Send to accept hidden seeded GB-Agent drafts", () => {
		const text = source();
		expect(text).toContain("acceptSeededDraftRef");
		expect(text).toContain('if (mode === "freeform" && seededDraft)');
		expect(text).toContain("const seededDraft = seededDraftId");
		expect(text).toContain(
			"const accepted = await acceptSeededDraft(seededDraft);",
		);
		expect(text).toContain('setSendError(t("drafts.errors.unableToAccept"));');
		expect(text).toContain(
			'setSendError(t("drafts.errors.sendSeededDraftAsTemplate"));',
		);
		expect(text).toContain("sendDraftWithComponents");
		expect(text).toContain(
			"editSeededDraftIdRef.current[selectedConversationId]",
		);
	});

	it("uses a single send button (label + dropdown arrow) with a Template drop-up menu and a Draft-with-me icon to its left", () => {
		// v0.18.51: the composer collapsed to a single send button — the label
		// is `composer.send`, the dropdown trigger is `composer.sendOptions`, and
		// the Template item is reachable via the drop-up menu. The Draft-with-me
		// icon (iconOnly) sits just to the LEFT of the send button at the
		// bottom-right of the bubble.
		const text = source();
		// Single send button with the new label.
		expect(text).toMatch(/>\s*\{t\("composer\.send"\)\}\s*<\/Button>/);
		// Dropdown trigger aria-label.
		expect(text).toContain('aria-label={t("composer.sendOptions")}');
		// Drop-up menu with a Template item.
		expect(text).toMatch(
			/>\s*\{t\("composer\.template"\)\}\s*<\/DropdownMenuItem>/,
		);
		// The Template item must NOT be hard-disabled on the NO_TEMPLATE_VALUE
		// sentinel — the previous v0.18.50 <Select> UI that set
		// selectedTemplateId was removed in v0.18.51, so the only way to
		// reach the Template dialog is to click the item while the sentinel
		// is still selected (the click handler auto-selects the first
		// available template in that case).
		expect(text).not.toMatch(
			/disabled=\{[^}]*selectedTemplateId\s*===\s*NO_TEMPLATE_VALUE[^}]*\}/,
		);
		// The light-red eraser sits immediately beside the single Draft-with-me
		// icon and clears the browser-local composer draft.
		expect(text).toContain("<EraserIcon");
		expect(text).toContain("onClick={clearComposer}");
		expect(text).toContain('aria-label={t("composer.clear")}');
		// Draft-with-me icon (still the only AI trigger).
		expect(text).toContain("<GbAgentDraftWithMeAction");
		expect(text).toContain("iconOnly");
		// The old separate freeform / template send buttons are gone.
		expect(text).not.toContain('aria-label={t("composer.freeform")}');
		expect(text).not.toContain('aria-label={t("composer.template")}');
		// The SendModeHint caption row was retired from the composer — the
		// send-mode affordance now lives in the keyboard-shortcuts dialog
		// (ShortcutHelp receives sendMode + onSendModeToggle), and the
		// recovered vertical space went to a taller textarea.
		expect(text).not.toContain("<SendModeHint");
		expect(text).toContain("onSendModeToggle={toggleSendMode}");
		expect(text).toContain("sendMode={sendMode}");
	});

	it("hydrates selected conversation detail when opening the Bio pane", () => {
		const text = source();
		expect(text).toContain("hydrateConversationDetail");
		expect(text).toContain("/api/inbox/conversations?");
		expect(text).toContain("void hydrateConversationDetail(");
		expect(text).toContain("selectedConversation.id,");
	});

	it("re-hydrates Bio pane detail when the selected conversation changes while the pane is already open", () => {
		// Regression guard for the gap left by #1554: the toggle-click hydration
		// only fires on closed→open transitions. Operators who keep the Bio
		// drawer pinned while stepping through the list were seeing the pane
		// render the previous thread's list-envelope (clientContext stripped)
		// for every subsequent selection, silently dropping Travio/attribute
		// cards. The fix is a desktop useEffect keyed on
		// (isContactPaneOpen, selectedConversation?.id) that ref-guards exactly
		// one hydration per (pane, id) pair so the merge can't loop.
		const text = source();
		expect(text).toContain("bioPaneHydratedIdRef");
		expect(text).toContain("if (!isContactPaneOpen) {");
		expect(text).toContain("if (bioPaneHydratedIdRef.current === id) return;");
		expect(text).toContain("bioPaneHydratedIdRef.current = id;");
		expect(text).toContain(
			"}, [isContactPaneOpen, selectedConversation?.id, hydrateConversationDetail]);",
		);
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
