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
