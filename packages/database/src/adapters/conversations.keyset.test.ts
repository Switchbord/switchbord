import { describe, expect, it } from "vitest";
import type { Row } from "../../types";
import { computeNextConversationCursor } from "./conversations";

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
