// BORD-1101 (PR #1616 review B1 + note 1): keep the inbox in sync with
// server-side changes without per-event refetches.
import type { Conversation } from "@repo/domain";
import { applyBroadRefreshPreservation } from "../inbox-workspace-helpers";

/** At most one drafts resync per window for the open conversation. */
export const DRAFTS_RESYNC_INTERVAL_MS = 2_000;

export type DraftsResyncScheduler = {
	/**
	 * A realtime event or a wake hinted that server state changed: resync the
	 * open conversation's pending drafts. Leading + trailing throttle: the
	 * first request after a quiet window fetches at once, later ones collapse
	 * into one fetch at the end of the window, which starts after the last
	 * request, so the last event is always honoured.
	 */
	readonly request: () => void;
	/**
	 * A drafts fetch for the open conversation just started elsewhere
	 * (selection, accept/reject, connector-draft broadcast). It covers every
	 * earlier request and restarts the window, so nothing is fetched twice.
	 */
	readonly noteFetchStarted: () => void;
	/** Drop a queued trailing fetch (unmount). */
	readonly cancel: () => void;
};

/**
 * Server-side drafts (response-AI `agent.run`, campaign responder, accept or
 * reject in another tab) are not broadcast, and `message_drafts` is not in
 * the `supabase_realtime` publication, so the `message-drafts:`
 * postgres_changes channel never fires in production. Before BORD-1101 the
 * drafts were refetched as a side effect of every list change; this keeps
 * that "the next event surfaces it" behaviour with a bound.
 */
export const createDraftsResyncScheduler = ({
	getConversationId,
	fetchDrafts,
	intervalMs = DRAFTS_RESYNC_INTERVAL_MS,
	now = () => Date.now(),
}: {
	readonly getConversationId: () => string | null;
	readonly fetchDrafts: (conversationId: string) => void;
	readonly intervalMs?: number;
	readonly now?: () => number;
}): DraftsResyncScheduler => {
	let lastFetchStartedAt = Number.NEGATIVE_INFINITY;
	let timer: ReturnType<typeof setTimeout> | null = null;
	const cancel = () => {
		if (timer !== null) {
			clearTimeout(timer);
			timer = null;
		}
	};
	const run = () => {
		timer = null;
		// Read at fire time: the operator may have switched or closed it.
		const conversationId = getConversationId();
		if (!conversationId) return;
		lastFetchStartedAt = now();
		fetchDrafts(conversationId);
	};
	return {
		request: () => {
			// Nothing open: no fetch and no timer.
			if (!getConversationId()) return;
			// The queued trailing fetch starts after this request.
			if (timer !== null) return;
			const waitMs = lastFetchStartedAt + intervalMs - now();
			if (waitMs <= 0) {
				run();
				return;
			}
			timer = setTimeout(run, waitMs);
		},
		noteFetchStarted: () => {
			cancel();
			lastFetchStartedAt = now();
		},
		cancel,
	};
};

// v0.18.205: under the inbox_sort_at order, a row whose local activity
// (realtime message or own send) is at or after the broad request's start is
// newer than the snapshot, even before its targeted refresh has started (the
// refresh is debounced).
const hasLocalActivitySince = (
	conversation: Conversation,
	requestStartedAt: number | undefined,
): boolean => {
	if (requestStartedAt === undefined) return false;
	if (conversation.inboxSortAt === undefined) return false;
	const activityAt = Math.max(
		Date.parse(conversation.lastMessageAt),
		conversation.inboxSortAt ? Date.parse(conversation.inboxSortAt) : 0,
	);
	return Number.isFinite(activityAt) && activityAt >= requestStartedAt;
};

/**
 * A broad refresh response is a snapshot read when the request started. For
 * a conversation whose targeted refresh started after that, the local row is
 * newer (or will be once that refresh lands): keep it in place of the
 * snapshot's row, and keep it when the snapshot no longer lists it. Every
 * other row comes from the snapshot through `applyBroadRefreshPreservation`.
 *
 * `requestStartedAt` (epoch ms, optional): with the inbox_sort_at order, rows
 * whose local activity is at or after the request start are kept as well.
 */
export const applyBroadRefreshKeepingNewerRows = (
	current: Conversation[],
	refreshed: Conversation[],
	hasNewerTargetedRefresh: (conversationId: string) => boolean,
	requestStartedAt?: number,
): Conversation[] => {
	const newer = current.filter(
		(conversation) =>
			hasNewerTargetedRefresh(conversation.id) ||
			hasLocalActivitySince(conversation, requestStartedAt),
	);
	if (newer.length === 0) {
		return applyBroadRefreshPreservation(current, refreshed);
	}
	const newerById = new Map(
		newer.map((conversation) => [conversation.id, conversation]),
	);
	const merged = applyBroadRefreshPreservation(
		current,
		refreshed.map(
			(conversation) => newerById.get(conversation.id) ?? conversation,
		),
	);
	const mergedIds = new Set(merged.map((conversation) => conversation.id));
	const next = [...merged];
	for (const row of newer) {
		if (mergedIds.has(row.id)) continue;
		// Missing from the older snapshot only: re-insert at its recency slot.
		const rowAt = Date.parse(row.lastMessageAt);
		const index = next.findIndex(
			(conversation) => Date.parse(conversation.lastMessageAt) < rowAt,
		);
		next.splice(index === -1 ? next.length : index, 0, row);
	}
	return next;
};
