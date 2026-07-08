import { describe, expect, it } from "vitest";
import {
	deriveConversationCursorFrontier,
	hasMoreInitialInboxConversations,
	INITIAL_INBOX_PAGE_SIZE,
	pageContainsUnseenConversation,
} from "./inbox-workspace";

// The keyset frontier helper picks the oldest (last_message_at, id) pair among
// loaded conversations — the boundary the next "load more" page continues after.
// This is intentionally NOT the last rendered row: the inbox list is shown in
// priority order (pinned/unread first), so the visually-last row can be newer
// than another loaded row. Getting this wrong reintroduces the duplicate-page
// "load more spins but nothing appears" bug.

describe("deriveConversationCursorFrontier", () => {
	it("returns null for an empty list", () => {
		expect(deriveConversationCursorFrontier([])).toBeNull();
	});

	it("returns the only row's cursor for a single conversation", () => {
		expect(
			deriveConversationCursorFrontier([
				{ id: "a", lastMessageAt: "2026-05-31T12:00:00Z" },
			]),
		).toEqual({ id: "a", lastMessageAt: "2026-05-31T12:00:00Z" });
	});

	it("picks the OLDEST last_message_at, not the last array element", () => {
		// Display order (priority) puts the newest-but-pinned row last; the
		// frontier must still be the genuinely oldest conversation.
		const conversations = [
			{ id: "newest", lastMessageAt: "2026-05-31T12:00:00Z" },
			{ id: "oldest", lastMessageAt: "2026-05-29T08:00:00Z" },
			{ id: "pinned-recent", lastMessageAt: "2026-05-31T11:59:00Z" },
		];
		expect(deriveConversationCursorFrontier(conversations)).toEqual({
			id: "oldest",
			lastMessageAt: "2026-05-29T08:00:00Z",
		});
	});

	it("breaks ties on the lexicographically smaller id (matches id DESC ordering)", () => {
		const conversations = [
			{ id: "zzz", lastMessageAt: "2026-05-29T08:00:00Z" },
			{ id: "aaa", lastMessageAt: "2026-05-29T08:00:00Z" },
		];
		expect(deriveConversationCursorFrontier(conversations)).toEqual({
			id: "aaa",
			lastMessageAt: "2026-05-29T08:00:00Z",
		});
	});

	it("ignores rows with a missing last_message_at", () => {
		const conversations = [
			{ id: "no-ts", lastMessageAt: "" },
			{ id: "real", lastMessageAt: "2026-05-30T10:00:00Z" },
		];
		expect(deriveConversationCursorFrontier(conversations)).toEqual({
			id: "real",
			lastMessageAt: "2026-05-30T10:00:00Z",
		});
	});
});

describe("hasMoreInitialInboxConversations", () => {
	it("keeps load-more armed when the SSR inbox page is exactly full", () => {
		expect(hasMoreInitialInboxConversations(INITIAL_INBOX_PAGE_SIZE)).toBe(
			true,
		);
		expect(hasMoreInitialInboxConversations(INITIAL_INBOX_PAGE_SIZE - 1)).toBe(
			false,
		);
	});
});

// BORD-912/914: load-more chains keyset pages until one contains a row we
// don't already hold. Page-1 unread-overlay rows occupy id-space below the
// frontier, so an all-duplicate page is possible; Virtuoso's endReached only
// re-arms when the list grows, so stopping on a duplicate page would strand
// load-more permanently.
describe("pageContainsUnseenConversation", () => {
	it("is true when at least one incoming row is not loaded yet", () => {
		expect(
			pageContainsUnseenConversation(new Set(["a", "b"]), [
				{ id: "a" },
				{ id: "fresh" },
			]),
		).toBe(true);
	});

	it("is false when every incoming row is already loaded (overlay duplicates)", () => {
		expect(
			pageContainsUnseenConversation(new Set(["a", "b"]), [
				{ id: "a" },
				{ id: "b" },
			]),
		).toBe(false);
	});

	it("is false for an empty page", () => {
		expect(pageContainsUnseenConversation(new Set(["a"]), [])).toBe(false);
	});
});
