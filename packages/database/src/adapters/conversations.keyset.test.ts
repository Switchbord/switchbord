import { describe, expect, it } from "vitest";
import type { Row } from "../../types";
import {
	computeNextConversationCursor,
	computeNextConversationCursorAfterOverlay,
	mergeActiveFlagOverlayRows,
	mergeUnreadOverlayRows,
	shouldFetchActiveFlagOverlay,
	shouldFetchUnreadOverlay,
} from "./conversations";

// Keyset pagination cursor logic (BORD).
//
// computeNextConversationCursor is the pure boundary of the keyset list path:
// given a fetched page of conversation rows and the requested limit, it returns
// the cursor for the NEXT page, or null when the end has been reached. The rest
// of listConversationsKeyset (filters + multi-table hydration) is exercised by
// the API route + inbox-workspace integration tests; here we lock the cursor
// math, which is where off-by-one / end-detection regressions hide.

const makeConversationRow = (
	overrides: Partial<Row<"conversations">> = {},
): Row<"conversations"> =>
	({
		id: "conv-1",
		workspace_id: "ws-1",
		contact_id: "contact-1",
		last_message_at: "2026-05-31T12:00:00Z",
		archived_at: null,
		...overrides,
	}) as Row<"conversations">;

describe("computeNextConversationCursor", () => {
	it("returns null for an empty page (no rows, nothing more to load)", () => {
		expect(computeNextConversationCursor([], 40)).toBeNull();
	});

	it("returns null for a partial page (fewer rows than the limit = end reached)", () => {
		const rows = [
			makeConversationRow({ id: "a", last_message_at: "2026-05-31T12:00:00Z" }),
			makeConversationRow({ id: "b", last_message_at: "2026-05-31T11:00:00Z" }),
		];
		// Asked for 40, got 2 → no more pages.
		expect(computeNextConversationCursor(rows, 40)).toBeNull();
	});

	it("returns the last row as the cursor for a full page (more may exist)", () => {
		const rows = [
			makeConversationRow({ id: "a", last_message_at: "2026-05-31T12:00:00Z" }),
			makeConversationRow({ id: "b", last_message_at: "2026-05-31T11:00:00Z" }),
			makeConversationRow({ id: "c", last_message_at: "2026-05-31T10:00:00Z" }),
		];
		// Full page (limit === row count) → cursor is the last (oldest) row.
		expect(computeNextConversationCursor(rows, 3)).toEqual({
			lastMessageAt: "2026-05-31T10:00:00Z",
			id: "c",
		});
	});

	it("uses the id tie-breaker so rows sharing a timestamp page deterministically", () => {
		const rows = [
			makeConversationRow({
				id: "zzz",
				last_message_at: "2026-05-31T09:00:00Z",
			}),
			makeConversationRow({
				id: "mmm",
				last_message_at: "2026-05-31T09:00:00Z",
			}),
		];
		// Ordered (last_message_at DESC, id DESC) → last row in a full page is
		// the lexicographically smaller id at that timestamp.
		expect(computeNextConversationCursor(rows, 2)).toEqual({
			lastMessageAt: "2026-05-31T09:00:00Z",
			id: "mmm",
		});
	});
});

// BORD-914: the unread overlay guarantees unread conversations are never cut
// off by the recency window. These lock the two pure boundaries: the gate
// deciding WHEN the overlay query runs, and the merge/dedupe of overlay rows
// into the recency page. nextCursor derivation is covered above — it takes
// the recency-page rows only, so overlay rows can never distort keyset paging.
describe("shouldFetchUnreadOverlay", () => {
	it("runs on the first page (no cursor, no archive view, no membership filter)", () => {
		expect(
			shouldFetchUnreadOverlay({
				cursor: null,
				archivedOnly: false,
				usesServerSideMembershipFilter: false,
			}),
		).toBe(true);
	});

	it("does not run on cursor pages (overlay must not distort keyset paging)", () => {
		expect(
			shouldFetchUnreadOverlay({
				cursor: { lastMessageAt: "2026-05-31T09:00:00Z", id: "a" },
				archivedOnly: false,
				usesServerSideMembershipFilter: false,
			}),
		).toBe(false);
	});

	it("does not run in the archive drawer (historical view)", () => {
		expect(
			shouldFetchUnreadOverlay({
				cursor: null,
				archivedOnly: true,
				usesServerSideMembershipFilter: false,
			}),
		).toBe(false);
	});

	it("does not run under label/assignee membership filters (deliberate narrow views)", () => {
		expect(
			shouldFetchUnreadOverlay({
				cursor: null,
				archivedOnly: false,
				usesServerSideMembershipFilter: true,
			}),
		).toBe(false);
	});

	it("treats an undefined cursor like a first page", () => {
		expect(
			shouldFetchUnreadOverlay({ usesServerSideMembershipFilter: false }),
		).toBe(true);
	});
});

describe("shouldFetchActiveFlagOverlay", () => {
	it("uses the same bounded first-page eligibility as unread coverage", () => {
		expect(
			shouldFetchActiveFlagOverlay({
				cursor: null,
				archivedOnly: false,
				usesServerSideMembershipFilter: false,
			}),
		).toBe(true);
		expect(
			shouldFetchActiveFlagOverlay({
				cursor: { lastMessageAt: "2026-05-31T09:00:00Z", id: "a" },
				archivedOnly: false,
				usesServerSideMembershipFilter: false,
			}),
		).toBe(false);
	});
});

describe("mergeUnreadOverlayRows", () => {
	it("appends overlay rows the recency page missed, recency page first", () => {
		const recency = [{ id: "new-1" }, { id: "new-2" }];
		const overlay = [{ id: "old-unread-1" }, { id: "old-unread-2" }];
		expect(mergeUnreadOverlayRows(recency, overlay).map((r) => r.id)).toEqual([
			"new-1",
			"new-2",
			"old-unread-1",
			"old-unread-2",
		]);
	});

	it("dedupes overlay rows already inside the recency window (recency row wins)", () => {
		const recencyRow = { id: "both", marker: "recency" };
		const overlayRow = { id: "both", marker: "overlay" };
		const merged = mergeUnreadOverlayRows(
			[recencyRow, { id: "new-1", marker: "recency" }],
			[overlayRow, { id: "old-unread", marker: "overlay" }],
		);
		expect(merged.map((r) => r.id)).toEqual(["both", "new-1", "old-unread"]);
		expect(merged[0]).toBe(recencyRow);
	});

	it("returns the recency page unchanged when the overlay is empty", () => {
		const recency = [{ id: "a" }, { id: "b" }];
		expect(mergeUnreadOverlayRows(recency, []).map((r) => r.id)).toEqual([
			"a",
			"b",
		]);
	});

	it("returns overlay rows alone when the recency page is empty", () => {
		expect(
			mergeUnreadOverlayRows([], [{ id: "old-unread" }]).map((r) => r.id),
		).toEqual(["old-unread"]);
	});

	it("caps the combined set so hydration never exceeds the pre-overlay worst case", () => {
		const recency = Array.from({ length: 3 }, (_, i) => ({ id: `new-${i}` }));
		const overlay = Array.from({ length: 5 }, (_, i) => ({ id: `old-${i}` }));
		const merged = mergeUnreadOverlayRows(recency, overlay, 5);
		expect(merged.map((r) => r.id)).toEqual([
			"new-0",
			"new-1",
			"new-2",
			"old-0",
			"old-1",
		]);
	});

	it("never truncates recency rows even when they alone exceed the cap", () => {
		const recency = Array.from({ length: 4 }, (_, i) => ({ id: `new-${i}` }));
		const merged = mergeUnreadOverlayRows(recency, [{ id: "old-0" }], 2);
		expect(merged.map((r) => r.id)).toEqual([
			"new-0",
			"new-1",
			"new-2",
			"new-3",
		]);
	});

	it("does not let deduped duplicates consume cap budget", () => {
		const recency = [{ id: "both-a" }, { id: "both-b" }];
		const overlay = [{ id: "both-a" }, { id: "both-b" }, { id: "old-0" }];
		expect(
			mergeUnreadOverlayRows(recency, overlay, 3).map((r) => r.id),
		).toEqual(["both-a", "both-b", "old-0"]);
	});
});

describe("mergeActiveFlagOverlayRows", () => {
	it("reserves first-page capacity for active flags older than the recency window", () => {
		const recency = [
			{ id: "recent-1" },
			{ id: "recent-2" },
			{ id: "recent-3" },
		];
		const overlay = [{ id: "old-flagged" }];
		const result = mergeActiveFlagOverlayRows(recency, overlay, 3);

		expect(result.rows.map((row) => row.id)).toEqual([
			"recent-1",
			"recent-2",
			"old-flagged",
		]);
		expect(result.recencyRowsForCursor.map((row) => row.id)).toEqual([
			"recent-1",
			"recent-2",
		]);
	});

	it("keeps the cursor after the retained recency prefix so displaced rows are not skipped", () => {
		const fetched = [
			makeConversationRow({
				id: "recent-1",
				last_message_at: "2026-05-31T12:00:00Z",
			}),
			makeConversationRow({
				id: "recent-2",
				last_message_at: "2026-05-31T11:00:00Z",
			}),
			makeConversationRow({
				id: "recent-3",
				last_message_at: "2026-05-31T10:00:00Z",
			}),
		];
		const { recencyRowsForCursor } = mergeActiveFlagOverlayRows(
			fetched,
			[{ id: "old-flagged" }],
			3,
		);
		expect(
			computeNextConversationCursorAfterOverlay(
				fetched,
				recencyRowsForCursor,
				3,
			),
		).toEqual({ lastMessageAt: "2026-05-31T11:00:00Z", id: "recent-2" });
	});

	it("continues after a partial source page when flags displaced recency rows", () => {
		const fetched = [
			makeConversationRow({
				id: "recent-1",
				last_message_at: "2026-05-31T12:00:00Z",
			}),
			makeConversationRow({
				id: "recent-2",
				last_message_at: "2026-05-31T11:00:00Z",
			}),
		];
		const { recencyRowsForCursor } = mergeActiveFlagOverlayRows(
			fetched,
			[{ id: "old-flagged" }],
			2,
		);
		expect(
			computeNextConversationCursorAfterOverlay(
				fetched,
				recencyRowsForCursor,
				3,
			),
		).toEqual({ lastMessageAt: "2026-05-31T12:00:00Z", id: "recent-1" });
	});
});
