import { describe, expect, it } from "vitest";

import { resolveInboxSelectedConversation } from "./inbox-workspace";

describe("resolveInboxSelectedConversation", () => {
	it("keeps an explicitly selected search result open even when it is outside the visible filtered list", () => {
		const olderVisible = { id: "visible-thread", subject: "Visible thread" };
		const searchResultThread = {
			id: "search-result-thread",
			subject: "Matched by message search",
		};

		expect(
			resolveInboxSelectedConversation(
				[olderVisible, searchResultThread],
				[olderVisible],
				"search-result-thread",
			),
		).toBe(searchResultThread);
	});

	it("does not fall back to the first visible thread for a selected id that has not loaded yet", () => {
		const visibleThread = { id: "visible-thread", subject: "Visible thread" };

		expect(
			resolveInboxSelectedConversation(
				[visibleThread],
				[visibleThread],
				"not-loaded-yet",
			),
		).toBeNull();
	});
});
