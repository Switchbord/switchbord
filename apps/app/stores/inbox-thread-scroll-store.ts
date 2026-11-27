"use client";
import { create } from "zustand";

// Session-only scroll memory for the inbox thread pane.
//
// One entry per conversation id, written when the operator leaves a thread
// they had scrolled up in, and removed when they leave it at the bottom. A
// conversation without an entry opens at its latest message.
//
// This is a separate store from `useInboxStore` on purpose:
//   - it is in memory only (no `persist`), so a reload starts every thread
//     at the latest message again;
//   - InboxWorkspace reads `useInboxStore()` without a selector, so every
//     write there re-renders the whole workspace and rewrites the persisted
//     localStorage blob. Scroll bookkeeping must not do either.
//
// The thread list reads this store imperatively (`getState()`) when a
// conversation mounts and writes it when the conversation unmounts, so no
// component subscribes to it and a write never causes a render.

/** Newest message the operator had seen when they left the bottom. */
export interface InboxThreadLastSeenMessage {
	readonly id: string;
	readonly createdAt: string;
}

export interface InboxThreadScrollPosition {
	/** Render-item key of the first row intersecting the viewport. */
	readonly anchorKey: string;
	/**
	 * Row top minus viewport top, in px. Zero or negative: a negative value
	 * means the row was partly scrolled out above the viewport.
	 */
	readonly anchorOffset: number;
	/** Watermark for the "new messages" badge on the scroll-to-bottom button. */
	readonly lastSeen: InboxThreadLastSeenMessage | null;
}

/** Bound the in-memory map for long sessions; the oldest entries go first. */
export const MAX_REMEMBERED_THREAD_SCROLL_POSITIONS = 200;

interface InboxThreadScrollStore {
	positions: Record<string, InboxThreadScrollPosition>;
	rememberThreadScrollPosition: (
		conversationId: string,
		position: InboxThreadScrollPosition,
	) => void;
	forgetThreadScrollPosition: (conversationId: string) => void;
}

export const useInboxThreadScrollStore = create<InboxThreadScrollStore>()(
	(set) => ({
		positions: {},
		rememberThreadScrollPosition: (conversationId, position) =>
			set((state) => {
				// Re-insert so the entry becomes the newest one.
				const { [conversationId]: _previous, ...rest } = state.positions;
				const next: Record<string, InboxThreadScrollPosition> = {
					...rest,
					[conversationId]: position,
				};
				const keys = Object.keys(next);
				const overflow = keys.length - MAX_REMEMBERED_THREAD_SCROLL_POSITIONS;
				for (const key of keys.slice(0, Math.max(0, overflow))) {
					delete next[key];
				}
				return { positions: next };
			}),
		forgetThreadScrollPosition: (conversationId) =>
			set((state) => {
				if (!(conversationId in state.positions)) return state;
				const { [conversationId]: _removed, ...positions } = state.positions;
				return { positions };
			}),
	}),
);
