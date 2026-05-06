import { describe, expect, it } from "vitest";
import {
	DEFAULT_TRAVEL_SLASH_SHORTCUTS,
	filterSlashShortcuts,
	getSlashShortcutQuery,
	mergeDefaultSlashShortcuts,
	normalizeShortcutToken,
	renderSlashShortcutBody,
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
});
