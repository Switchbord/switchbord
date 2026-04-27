import { describe, expect, it } from "vitest";

import { deriveInboxTitleUnreadCount } from "./inbox-workspace";

describe("deriveInboxTitleUnreadCount", () => {
	it("sums unread message counts instead of total conversations", () => {
		const conversations = [
			{ unreadCount: 3 },
			{ unreadCount: 0 },
			{ unreadCount: 7 },
		] as const;

		expect(deriveInboxTitleUnreadCount(conversations)).toBe(10);
	});

	it("ignores resolved conversations so archived threads do not inflate the tab badge", () => {
		const conversations = [
			{ status: "open", unreadCount: 2 },
			{ status: "resolved", unreadCount: 99 },
			{ status: "pending", unreadCount: 4 },
		] as const;

		expect(deriveInboxTitleUnreadCount(conversations)).toBe(6);
	});

	it("treats missing unread counts as zero", () => {
		const conversations = [
			{ status: "open" },
			{ status: "open", unreadCount: 1 },
		] as const;

		expect(deriveInboxTitleUnreadCount(conversations)).toBe(1);
	});
});
