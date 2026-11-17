// BORD-1101: rollout flags for inbox client changes that alter WHEN the inbox
// talks to the server. Each defaults OFF, which keeps the v0.18.148
// behaviour; set the variable to "1"/"true"/"on" in Vercel to opt in.
//
// Literal `process.env.NEXT_PUBLIC_*` reads so Next.js inlines them into the
// client bundle; read at call time so tests can stub them per case.

const isOn = (value: string | undefined): boolean => {
	const normalized = value?.trim().toLowerCase();
	return normalized === "1" || normalized === "true" || normalized === "on";
};

/**
 * FE-11: on window focus / visibilitychange, skip the channel re-join and
 * the 250-row catch-up refetch while the socket is healthy and the tab was
 * hidden for less than a minute. A dead socket, a reported channel error or
 * a longer absence still recovers exactly as before.
 *
 * Roll out only after the always-on review fixes of PR #1616 (B1 drafts
 * resync, note 1 broad/targeted sequencing) have been live, and accept the
 * trade-offs of review note 4: a skipped wake also skips the wake drafts
 * resync and the list catch-up for absences under 60 s, and the 15 s
 * OWN_TEARDOWN_CLOSED_GRACE_MS also masks a genuine CLOSED that lands within
 * 15 s of our own reconnect.
 * Review: https://github.com/Switchbord/switchbord/pull/1616
 */
export const isInboxWakeSkipWhenHealthyEnabled = (): boolean =>
	isOn(process.env.NEXT_PUBLIC_INBOX_WAKE_SKIP_WHEN_HEALTHY);

/**
 * FE-01: apply realtime message / status payloads as deltas. When the event
 * carries a message row (or a message status) for a conversation that is
 * already loaded, the follow-up `?ids=…&envelopeOnly=1` refetch is skipped.
 * Events for conversations not loaded yet still refetch.
 *
 * DO NOT ENABLE until the skipped envelope fields are reconciled, e.g. by a
 * coarse throttled envelope refresh or events that carry the envelope
 * (PR #1616 review, note 2). Today the delta updates only messages, a
 * client-side unreadCount +1, lastMessageAt and the order, so after an
 * inbound message these stay stale: serviceWindowState /
 * serviceWindowClosesAt (the "template only" badge), status / archive /
 * reopen, auto-assignment, SLA deadline and first response, gbAgentDraft and
 * review, and unreadCount (never reconciled with reads in another tab).
 * Review: https://github.com/Switchbord/switchbord/pull/1616
 */
export const isInboxRealtimeDeltaApplyEnabled = (): boolean =>
	isOn(process.env.NEXT_PUBLIC_INBOX_REALTIME_DELTA_APPLY);

/**
 * FE-02: bound the realtime refresh queue — flush at least once per second
 * during a continuous event storm and split the id set into requests of at
 * most 100 ids (the route rejects more with 400 `invalid_ids`, which the
 * client swallowed, leaving rows stale).
 *
 * Requires the note-1 sequencing fix in refreshConversations (PR #1616):
 * each flush starts targeted refreshes, which used to discard any broad
 * refresh in flight (review note 3). Do not enable on a build without it;
 * more frequent flushes also mean more requests per storm.
 * Review: https://github.com/Switchbord/switchbord/pull/1616
 */
export const isInboxRefreshChunkingEnabled = (): boolean =>
	isOn(process.env.NEXT_PUBLIC_INBOX_REFRESH_CHUNKING);

/** FE-06: virtualize the mobile conversation list (react-virtuoso). */
export const isInboxMobileVirtualListEnabled = (): boolean =>
	isOn(process.env.NEXT_PUBLIC_INBOX_MOBILE_VIRTUAL_LIST);

/** Server-side cap of `/api/inbox/conversations?ids=` (route.ts). */
export const MAX_REFRESH_IDS_PER_REQUEST = 100;
/** Trailing debounce of the realtime refresh queue (unchanged). */
export const REALTIME_REFRESH_DEBOUNCE_MS = 120;
/** Max time an id may wait in the queue when chunking is enabled. */
export const REALTIME_REFRESH_MAX_WAIT_MS = 1_000;

export const chunkConversationIds = (
	ids: readonly string[],
	size: number = MAX_REFRESH_IDS_PER_REQUEST,
): string[][] => {
	const chunks: string[][] = [];
	for (let index = 0; index < ids.length; index += size) {
		chunks.push(ids.slice(index, index + size));
	}
	return chunks;
};

/**
 * Delay before the next flush of the refresh queue: the trailing debounce,
 * clamped so the oldest queued event never waits longer than `maxWaitMs`.
 */
export const resolveRefreshQueueDelay = ({
	now,
	firstQueuedAt,
	debounceMs = REALTIME_REFRESH_DEBOUNCE_MS,
	maxWaitMs = REALTIME_REFRESH_MAX_WAIT_MS,
}: {
	readonly now: number;
	readonly firstQueuedAt: number;
	readonly debounceMs?: number;
	readonly maxWaitMs?: number;
}): number =>
	Math.max(0, Math.min(debounceMs, firstQueuedAt + maxWaitMs - now));
