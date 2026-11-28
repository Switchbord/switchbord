import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database, Row } from "../../types";
import {
	classifyMissingInboxSortKeyError,
	computeInboxSortKeyCursorAfterOverlay,
	InboxSortKeyUnavailableError,
	isInboxSortKeyEnabled,
	isInboxSortKeyFilteredEnabled,
	isMissingInboxSortKeyError,
	listInboxSortKeyPage,
	markInboxSortKeyUnavailable,
	readInboxSortAtForClient,
	resetInboxSortKeyAvailabilityForTests,
	runWithInboxSortKeyWrite,
} from "./conversations-inbox-sort";

// The two-tier paging itself runs against real Postgres + PostgREST in
// pg-tests/inbox-sort-at.pg-test.ts. These lock the gating and fallbacks.
// Synthetic ids only.

const row = (overrides: Record<string, unknown>) =>
	({
		id: "conv-1",
		workspace_id: "ws-1",
		last_message_at: "2026-11-20T10:00:00.000Z",
		...overrides,
	}) as unknown as Row<"conversations">;

// Every read answers with `response`.
const stubAdmin = (response: {
	data: unknown;
	error: { code?: string; message: string } | null;
}) => {
	const builder: Record<string, unknown> = {};
	for (const method of [
		"select",
		"eq",
		"is",
		"not",
		"or",
		"in",
		"order",
		"limit",
	]) {
		builder[method] = () => builder;
	}
	// biome-ignore lint/suspicious/noThenProperty: fake Supabase query builders are awaitable in adapter tests.
	builder.then = (resolve: (value: unknown) => unknown) =>
		Promise.resolve(response).then(resolve);
	return {
		from: () => builder,
		rpc: () => Promise.resolve(response),
	} as unknown as SupabaseClient<Database>;
};

beforeEach(() => {
	resetInboxSortKeyAvailabilityForTests();
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("INBOX_SORT_KEY gate", () => {
	it("is off unless INBOX_SORT_KEY=inbox_sort_at", () => {
		vi.stubEnv("INBOX_SORT_KEY", "");
		expect(isInboxSortKeyEnabled()).toBe(false);
		vi.stubEnv("INBOX_SORT_KEY", "last_message_at");
		expect(isInboxSortKeyEnabled()).toBe(false);
		vi.stubEnv("INBOX_SORT_KEY", "inbox_sort_at");
		expect(isInboxSortKeyEnabled()).toBe(true);
	});

	it("backs off for a minute after the column turned out to be missing", () => {
		vi.stubEnv("INBOX_SORT_KEY", "inbox_sort_at");
		const now = Date.parse("2026-11-20T10:00:00.000Z");
		markInboxSortKeyUnavailable(new Error("column missing"), now);
		expect(isInboxSortKeyEnabled(now + 30_000)).toBe(false);
		expect(isInboxSortKeyFilteredEnabled(now + 30_000)).toBe(false);
		expect(isInboxSortKeyEnabled(now + 61_000)).toBe(true);
	});

	it("backs off only the label/assignee views when just the RPC is missing", () => {
		vi.stubEnv("INBOX_SORT_KEY", "inbox_sort_at");
		const now = Date.parse("2026-11-20T10:00:00.000Z");
		markInboxSortKeyUnavailable(
			new InboxSortKeyUnavailableError("rpc missing", "rpc"),
			now,
		);
		expect(isInboxSortKeyEnabled(now + 30_000)).toBe(true);
		expect(isInboxSortKeyFilteredEnabled(now + 30_000)).toBe(false);
		expect(isInboxSortKeyFilteredEnabled(now + 61_000)).toBe(true);
	});
});

describe("runWithInboxSortKeyWrite", () => {
	type WriteResult = {
		readonly error: { code?: string; message: string } | null;
	};
	const recorder = (errorFor: (patch: object) => WriteResult["error"]) => {
		const patches: object[] = [];
		const write = async (sortKey: { inbox_sort_at?: string }) => {
			patches.push(sortKey);
			return { error: errorFor(sortKey) } satisfies WriteResult;
		};
		return { patches, write };
	};

	it("adds nothing while the flag is off", async () => {
		const { patches, write } = recorder(() => null);
		await runWithInboxSortKeyWrite(write, "2026-11-20T10:00:00.000Z");
		expect(patches).toEqual([{}]);
	});

	it("writes inbox_sort_at with the given time while the flag is on", async () => {
		vi.stubEnv("INBOX_SORT_KEY", "inbox_sort_at");
		const { patches, write } = recorder(() => null);
		await runWithInboxSortKeyWrite(write, "2026-11-20T10:00:00.000Z");
		expect(patches).toEqual([{ inbox_sort_at: "2026-11-20T10:00:00.000Z" }]);
	});

	it("retries without the column when it does not exist, so a write never fails on the flag", async () => {
		vi.stubEnv("INBOX_SORT_KEY", "inbox_sort_at");
		const { patches, write } = recorder((patch) =>
			"inbox_sort_at" in patch
				? {
						code: "PGRST204",
						message:
							"Could not find the 'inbox_sort_at' column of 'conversations' in the schema cache",
					}
				: null,
		);
		const result = await runWithInboxSortKeyWrite(
			write,
			"2026-11-20T10:00:00.000Z",
		);
		expect(result.error).toBeNull();
		expect(patches).toEqual([
			{ inbox_sort_at: "2026-11-20T10:00:00.000Z" },
			{},
		]);
		expect(isInboxSortKeyEnabled()).toBe(false);
	});
});

describe("isMissingInboxSortKeyError", () => {
	it("recognises an unapplied migration", () => {
		expect(
			isMissingInboxSortKeyError({
				code: "42703",
				message: "column conversations.inbox_sort_at does not exist",
			}),
		).toBe(true);
		expect(
			isMissingInboxSortKeyError({
				code: "PGRST202",
				message:
					"Could not find the function public.list_filtered_conversation_ids_by_inbox_sort",
			}),
		).toBe(true);
		expect(
			isMissingInboxSortKeyError({
				message: "column conversations.inbox_sort_at does not exist",
			}),
		).toBe(true);
	});

	it("does not mistake other errors for it", () => {
		expect(
			isMissingInboxSortKeyError({
				code: "57014",
				message: "statement timeout",
			}),
		).toBe(false);
		expect(isMissingInboxSortKeyError(null)).toBe(false);
	});
});

describe("listInboxSortKeyPage errors", () => {
	const input = { limit: 40, cursor: null, labelIds: [], assigneeIds: [] };

	it("throws InboxSortKeyUnavailableError when the column is missing", async () => {
		const admin = stubAdmin({
			data: null,
			error: {
				code: "42703",
				message: "column conversations.inbox_sort_at does not exist",
			},
		});
		await expect(
			listInboxSortKeyPage(admin, "ws-1", input),
		).rejects.toBeInstanceOf(InboxSortKeyUnavailableError);
	});

	it("throws InboxSortKeyUnavailableError when the RPC is missing (label views)", async () => {
		const admin = stubAdmin({
			data: null,
			error: {
				code: "PGRST202",
				message:
					"Could not find the function public.list_filtered_conversation_ids_by_inbox_sort",
			},
		});
		const failure = listInboxSortKeyPage(admin, "ws-1", {
			...input,
			labelIds: ["label-1"],
		});
		await expect(failure).rejects.toBeInstanceOf(InboxSortKeyUnavailableError);
		await expect(failure).rejects.toMatchObject({ part: "rpc" });
	});

	it("classifies which part of the migration is missing", () => {
		expect(
			classifyMissingInboxSortKeyError({
				code: "42703",
				message: "column conversations.inbox_sort_at does not exist",
			}),
		).toBe("column");
		expect(
			classifyMissingInboxSortKeyError({
				code: "PGRST202",
				message:
					"Could not find the function public.list_filtered_conversation_ids_by_inbox_sort",
			}),
		).toBe("rpc");
		expect(
			classifyMissingInboxSortKeyError({ code: "57014", message: "timeout" }),
		).toBeNull();
	});

	it("rethrows any other read error as is", async () => {
		const admin = stubAdmin({
			data: null,
			error: { code: "57014", message: "canceling statement due to timeout" },
		});
		const failure = listInboxSortKeyPage(admin, "ws-1", input);
		await expect(failure).rejects.toThrow(/timeout/);
		await expect(failure).rejects.not.toBeInstanceOf(
			InboxSortKeyUnavailableError,
		);
	});
});

describe("computeInboxSortKeyCursorAfterOverlay", () => {
	const rows = [
		row({ id: "b", inbox_sort_at: "2026-11-20T10:00:00.000Z" }),
		row({ id: "a", inbox_sort_at: "2026-11-20T09:00:00.000Z" }),
		row({
			id: "c",
			inbox_sort_at: null,
			last_message_at: "2026-11-20T12:00:00.000Z",
		}),
	];

	it("returns the page cursor when nothing was displaced", () => {
		const page = {
			rows,
			tiers: ["main", "main", "unsorted"] as const,
			nextCursor: null,
		};
		expect(
			computeInboxSortKeyCursorAfterOverlay(
				{ ...page, tiers: [...page.tiers] },
				rows,
			),
		).toBeNull();
	});

	it("resumes after the last kept row in its tier when the flag overlay displaced rows", () => {
		const page = {
			rows,
			tiers: ["main", "main", "unsorted"] as Array<"main" | "unsorted">,
			nextCursor: null,
		};
		expect(
			computeInboxSortKeyCursorAfterOverlay(page, rows.slice(0, 2)),
		).toEqual({
			lastMessageAt: "2026-11-20T09:00:00.000Z",
			id: "a",
			tier: "main",
		});
		const withUnsorted = {
			...page,
			rows: [rows[0], rows[2], row({ id: "d", inbox_sort_at: null })],
			tiers: ["main", "unsorted", "unsorted"] as Array<"main" | "unsorted">,
		};
		expect(
			computeInboxSortKeyCursorAfterOverlay(
				withUnsorted,
				withUnsorted.rows.slice(0, 2),
			),
		).toEqual({
			lastMessageAt: "2026-11-20T12:00:00.000Z",
			id: "c",
			tier: "unsorted",
		});
	});
});

describe("readInboxSortAtForClient", () => {
	it("omits the field while the flag is off, so the client keeps the old order", () => {
		expect(
			readInboxSortAtForClient(
				row({ inbox_sort_at: "2026-11-20T10:00:00.000Z" }),
			),
		).toBeUndefined();
	});

	it("sends the key, or null for a conversation without inbox activity, when the flag is on", () => {
		vi.stubEnv("INBOX_SORT_KEY", "inbox_sort_at");
		expect(
			readInboxSortAtForClient(
				row({ inbox_sort_at: "2026-11-20T10:00:00.000Z" }),
			),
		).toBe("2026-11-20T10:00:00.000Z");
		expect(readInboxSortAtForClient(row({ inbox_sort_at: null }))).toBeNull();
	});

	it("omits the field when the flag is on but the column does not exist yet", () => {
		vi.stubEnv("INBOX_SORT_KEY", "inbox_sort_at");
		expect(readInboxSortAtForClient(row({}))).toBeUndefined();
	});
});
