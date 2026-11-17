import type { Conversation } from "@repo/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyBroadRefreshPreservation } from "../inbox-workspace-helpers";
import {
	applyBroadRefreshKeepingNewerRows,
	createDraftsResyncScheduler,
	DRAFTS_RESYNC_INTERVAL_MS,
} from "./inbox-refresh-sync";

describe("createDraftsResyncScheduler (PR #1616 review B1)", () => {
	let open: string | null;
	let fetched: string[];
	const make = () =>
		createDraftsResyncScheduler({
			getConversationId: () => open,
			fetchDrafts: (conversationId) => {
				fetched.push(conversationId);
			},
		});

	beforeEach(() => {
		vi.useFakeTimers();
		open = "conv-a";
		fetched = [];
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("fetches at once after a quiet window", () => {
		make().request();
		expect(fetched).toEqual(["conv-a"]);
	});

	it("collapses a burst into one trailing fetch that starts after the last request", () => {
		const scheduler = make();
		scheduler.request();
		for (let index = 0; index < 150; index += 1) {
			vi.advanceTimersByTime(10);
			scheduler.request();
		}
		expect(fetched).toHaveLength(1);
		vi.advanceTimersByTime(DRAFTS_RESYNC_INTERVAL_MS);
		expect(fetched).toHaveLength(2);
		vi.advanceTimersByTime(10 * DRAFTS_RESYNC_INTERVAL_MS);
		expect(fetched).toHaveLength(2);
	});

	it("does nothing (no timer) while no conversation is open", () => {
		open = null;
		const scheduler = make();
		scheduler.request();
		scheduler.request();
		expect(vi.getTimerCount()).toBe(0);
		expect(fetched).toEqual([]);
	});

	it("reads the open conversation when the trailing fetch fires", () => {
		const scheduler = make();
		scheduler.request();
		scheduler.request();
		open = "conv-b";
		vi.advanceTimersByTime(DRAFTS_RESYNC_INTERVAL_MS);
		expect(fetched).toEqual(["conv-a", "conv-b"]);
	});

	it("a fetch started elsewhere covers queued requests and restarts the window", () => {
		const scheduler = make();
		scheduler.request();
		scheduler.request();
		vi.advanceTimersByTime(500);
		scheduler.noteFetchStarted();
		vi.advanceTimersByTime(DRAFTS_RESYNC_INTERVAL_MS);
		expect(fetched).toEqual(["conv-a"]);
		scheduler.request();
		expect(fetched).toEqual(["conv-a", "conv-a"]);
		scheduler.request();
		scheduler.cancel();
		vi.advanceTimersByTime(DRAFTS_RESYNC_INTERVAL_MS);
		expect(fetched).toHaveLength(2);
	});
});

describe("applyBroadRefreshKeepingNewerRows (PR #1616 review note 1)", () => {
	const row = (id: string, minute: number, subject = id) =>
		({
			id,
			subject,
			lastMessageAt: `2026-11-17T09:${String(minute).padStart(2, "0")}:00.000Z`,
			messages: [],
		}) as unknown as Conversation;
	const current = [row("a", 30), row("b", 20, "b newer"), row("c", 10)];

	it("without newer targeted refreshes it is applyBroadRefreshPreservation", () => {
		const refreshed = [row("a", 31, "a broad"), row("c", 10)];
		expect(
			applyBroadRefreshKeepingNewerRows(current, refreshed, () => false),
		).toEqual(applyBroadRefreshPreservation(current, refreshed));
	});

	it("keeps the local row of a conversation refreshed after the snapshot", () => {
		const refreshed = [
			row("a", 31, "a broad"),
			row("b", 15, "b stale"),
			row("c", 10),
		];
		const next = applyBroadRefreshKeepingNewerRows(
			current,
			refreshed,
			(id) => id === "b",
		);
		expect(next.map((c) => c.subject)).toEqual(["a broad", "b newer", "c"]);
	});

	it("re-inserts a newer row the older snapshot no longer lists", () => {
		const refreshed = [row("a", 31, "a broad"), row("c", 10)];
		expect(
			applyBroadRefreshPreservation(current, refreshed).map((c) => c.id),
		).toEqual(["a", "c"]);
		const next = applyBroadRefreshKeepingNewerRows(
			current,
			refreshed,
			(id) => id === "b",
		);
		expect(next.map((c) => c.subject)).toEqual(["a broad", "b newer", "c"]);
	});
});
