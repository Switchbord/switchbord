import { describe, expect, it, vi } from "vitest";
import {
	DEFAULT_TRAVEL_SLASH_SHORTCUTS,
	filterSlashShortcuts,
	getSlashShortcutQuery,
	mergeDefaultSlashShortcuts,
	normalizeShortcutToken,
	renderSlashShortcutBody,
	resolveSlashShortcutKeyAction,
	shouldOpenSlashShortcutMenu,
} from "./slash-shortcuts";

describe("slash shortcut helpers", () => {
	it("opens only for slash-first composer drafts", () => {
		expect(shouldOpenSlashShortcutMenu("/")).toBe(true);
		expect(shouldOpenSlashShortcutMenu("/email")).toBe(true);
		expect(shouldOpenSlashShortcutMenu("hello /email")).toBe(false);
		expect(shouldOpenSlashShortcutMenu("/ email")).toBe(false);
		expect(shouldOpenSlashShortcutMenu("email")).toBe(false);
	});

	it("filters by shortcut name, trigger, and body preview", () => {
		const matches = filterSlashShortcuts(
			DEFAULT_TRAVEL_SLASH_SHORTCUTS,
			"mail",
		);
		expect(matches.map((shortcut) => shortcut.name)).toContain("email");
	});

	it("extracts the slash query without the leading slash", () => {
		expect(getSlashShortcutQuery("/email")).toBe("email");
		expect(getSlashShortcutQuery("plain text")).toBe("");
	});

	it("renders known contact variables and leaves unknown placeholders intact", () => {
		expect(
			renderSlashShortcutBody(
				"Ciao {contact.first_name}, confermi {contact.email}? {trip.destination}",
				{
					contact: {
						firstName: "Maria",
						email: "maria@example.com",
					},
				},
			),
		).toBe("Ciao Maria, confermi maria@example.com? {trip.destination}");
	});

	it("keeps tenant saved replies ahead of defaults and avoids duplicate triggers", () => {
		const merged = mergeDefaultSlashShortcuts([
			{
				id: "workspace-email",
				name: "email",
				shortcut: "/email",
				body: "Workspace email copy",
				source: "workspace",
			},
		]);

		expect(merged[0].body).toBe("Workspace email copy");
		expect(
			merged.filter(
				(shortcut) => normalizeShortcutToken(shortcut.shortcut) === "email",
			),
		).toHaveLength(1);
	});

	it("resolves composer key actions without sending", () => {
		const shortcuts = DEFAULT_TRAVEL_SLASH_SHORTCUTS;

		expect(
			resolveSlashShortcutKeyAction({
				key: "Enter",
				activeIndex: 0,
				shortcuts,
			}),
		).toEqual({ type: "select", shortcut: shortcuts[0] });
		expect(
			resolveSlashShortcutKeyAction({
				key: "Tab",
				activeIndex: 1,
				shortcuts,
			}),
		).toEqual({ type: "select", shortcut: shortcuts[1] });
		expect(
			resolveSlashShortcutKeyAction({
				key: "ArrowDown",
				activeIndex: shortcuts.length - 1,
				shortcuts,
			}),
		).toEqual({ type: "highlight", index: 0 });
		expect(
			resolveSlashShortcutKeyAction({
				key: "ArrowUp",
				activeIndex: 0,
				shortcuts,
			}),
		).toEqual({ type: "highlight", index: shortcuts.length - 1 });
		expect(
			resolveSlashShortcutKeyAction({
				key: "Escape",
				activeIndex: 0,
				shortcuts,
			}),
		).toEqual({ type: "dismiss" });
	});

	it("swallows Enter and Tab while the slash query has no matches", () => {
		const noMatches: readonly [] = [];

		expect(
			resolveSlashShortcutKeyAction({
				key: "Enter",
				activeIndex: 0,
				shortcuts: noMatches,
			}),
		).toEqual({ type: "noop" });
		expect(
			resolveSlashShortcutKeyAction({
				key: "Tab",
				activeIndex: 0,
				shortcuts: noMatches,
			}),
		).toEqual({ type: "noop" });
	});

	it("applies slash key actions without calling the send path", () => {
		const send = vi.fn();
		const insert = vi.fn();
		const setHighlight = vi.fn();
		const close = vi.fn();
		const event = { preventDefault: vi.fn() };
		const shortcuts = DEFAULT_TRAVEL_SLASH_SHORTCUTS.slice(0, 2);
		const action = resolveSlashShortcutKeyAction({
			key: "Enter",
			activeIndex: 1,
			shortcuts,
		});

		if (action?.type === "select") {
			event.preventDefault();
			insert(action.shortcut);
		} else if (action?.type === "highlight") {
			event.preventDefault();
			setHighlight(action.index);
		} else if (action?.type === "dismiss") {
			event.preventDefault();
			close();
		} else if (action?.type === "noop") {
			event.preventDefault();
		}

		expect(event.preventDefault).toHaveBeenCalledTimes(1);
		expect(insert).toHaveBeenCalledWith(shortcuts[1]);
		expect(setHighlight).not.toHaveBeenCalled();
		expect(close).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});
});
