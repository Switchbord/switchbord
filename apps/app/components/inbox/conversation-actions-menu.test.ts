import { describe, expect, it } from "vitest";
import {
	isMutedAt,
	sortConversationsByInboxPriority,
	sortConversationsPinnedFirst,
} from "./conversation-actions-menu";

describe("sortConversationsPinnedFirst", () => {
	it("places pinned conversations before unpinned, regardless of lastMessageAt", () => {
		const items = [
			{
				id: "a",
				pinnedAt: null,
				lastMessageAt: "2026-04-22T18:30:00Z",
			},
			{
				id: "b",
				pinnedAt: "2026-04-20T09:00:00Z",
				lastMessageAt: "2026-04-21T09:00:00Z",
			},
			{
				id: "c",
				pinnedAt: null,
				lastMessageAt: "2026-04-22T19:00:00Z",
			},
		];
		const sorted = sortConversationsPinnedFirst(items);
		expect(sorted[0].id).toBe("b");
		// unpinned items ordered by lastMessageAt desc
		expect(sorted[1].id).toBe("c");
		expect(sorted[2].id).toBe("a");
	});

	it("orders pinned items by pinned_at desc (most recently pinned first)", () => {
		const items = [
			{
				id: "older",
				pinnedAt: "2026-04-10T00:00:00Z",
				lastMessageAt: "2026-04-22T09:00:00Z",
			},
			{
				id: "newer",
				pinnedAt: "2026-04-22T00:00:00Z",
				lastMessageAt: "2026-04-21T09:00:00Z",
			},
		];
		const sorted = sortConversationsPinnedFirst(items);
		expect(sorted.map((i) => i.id)).toEqual(["newer", "older"]);
	});
});

describe("sortConversationsByInboxPriority", () => {
	it("moves active conversation flags to the top by their most recent activation", () => {
		const items = [
			{
				id: "recent-unflagged",
				lastMessageAt: "2026-04-26T10:00:00Z",
				unreadCount: 1,
				activeFlags: [],
			},
			{
				id: "older-flag",
				lastMessageAt: "2026-04-01T10:00:00Z",
				activeFlags: [
					{ id: "flag-1", color: "amber", activatedAt: "2026-04-25T09:00:00Z" },
				],
			},
			{
				id: "newer-flag",
				lastMessageAt: "2026-04-01T09:00:00Z",
				activeFlags: [
					{ id: "flag-2", color: "rose", activatedAt: "2026-04-26T09:00:00Z" },
				],
			},
		];

		expect(
			sortConversationsByInboxPriority(items).map((item) => item.id),
		).toEqual(["newer-flag", "older-flag", "recent-unflagged"]);
	});

	it("keeps most recent conversations at the top even when an older thread is pinned", () => {
		const items = [
			{
				id: "older-pinned",
				pinnedAt: "2026-04-26T08:00:00Z",
				lastMessageAt: "2026-04-26T09:00:00Z",
			},
			{
				id: "newer-unpinned",
				pinnedAt: null,
				lastMessageAt: "2026-04-26T10:00:00Z",
			},
		];

		const sorted = sortConversationsByInboxPriority(items);

		expect(sorted.map((i) => i.id)).toEqual(["newer-unpinned", "older-pinned"]);
	});

	it("places conversations with unreadCount > 0 at the top (score=3)", () => {
		// Freeze time-sensitive score by using old timestamps (score 1 or 0)
		const items = [
			{
				id: "read-with-inbound",
				lastMessageAt: "2026-04-01T09:00:00Z",
				unreadCount: 0,
				messages: [{ direction: "inbound", createdAt: "2026-04-01T09:00:00Z" }],
			},
			{
				id: "unread",
				lastMessageAt: "2026-04-01T08:00:00Z",
				unreadCount: 1,
				messages: [{ direction: "inbound", createdAt: "2026-04-01T08:00:00Z" }],
			},
			{
				id: "read-with-outbound",
				lastMessageAt: "2026-04-01T10:00:00Z",
				unreadCount: 0,
				messages: [
					{ direction: "outbound", createdAt: "2026-04-01T10:00:00Z" },
				],
			},
		];

		// Override Date.now used internally by passing through real sort
		// The sort uses Date.now() internally so we just verify relative order:
		// unread (score 3) > read-with-inbound (score 1) > read-with-outbound (score 0)
		const sorted = sortConversationsByInboxPriority(items);

		expect(sorted[0].id).toBe("unread");
		// read-with-inbound (score 1) should beat read-with-outbound (score 0)
		const otherIds = sorted.slice(1).map((i) => i.id);
		expect(otherIds).toContain("read-with-inbound");
		expect(otherIds).toContain("read-with-outbound");
		expect(otherIds.indexOf("read-with-inbound")).toBeLessThan(
			otherIds.indexOf("read-with-outbound"),
		);
	});

	it("treats successful GB-Agent outbound replies as read for inbox priority", () => {
		const items = [
			{
				id: "ai-answered",
				lastMessageAt: "2026-04-01T10:00:00Z",
				unreadCount: 1,
				messages: [
					{
						direction: "outbound",
						createdAt: "2026-04-01T10:00:00Z",
						authorLabel: "GB Agent",
						meta: { aiGenerated: true, sourceDraftId: "draft-1" },
					},
				],
			},
			{
				id: "human-unread",
				lastMessageAt: "2026-04-01T09:00:00Z",
				unreadCount: 1,
				messages: [{ direction: "inbound", createdAt: "2026-04-01T09:00:00Z" }],
			},
		];

		const sorted = sortConversationsByInboxPriority(items);

		expect(sorted.map((item) => item.id)).toEqual([
			"human-unread",
			"ai-answered",
		]);
	});
});

describe("isMutedAt", () => {
	const now = new Date("2026-04-22T18:00:00Z");
	it("false for null / empty", () => {
		expect(isMutedAt(null, now)).toBe(false);
		expect(isMutedAt(undefined, now)).toBe(false);
	});
	it("true for 'infinity'", () => {
		expect(isMutedAt("infinity", now)).toBe(true);
	});
	it("false for past timestamps", () => {
		expect(isMutedAt("2026-04-22T17:00:00Z", now)).toBe(false);
	});
	it("true for future timestamps", () => {
		expect(isMutedAt("2026-04-22T20:00:00Z", now)).toBe(true);
	});
	it("false for garbage strings", () => {
		expect(isMutedAt("not a date", now)).toBe(false);
	});
});
