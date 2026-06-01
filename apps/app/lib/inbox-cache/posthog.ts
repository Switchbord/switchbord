// BORD-512: thin PostHog wrapper for the inbox local cache.
//
// Reads `window.posthog` lazily so this module is safe to import from
// anywhere — including modules that may run during SSR/edge. We do NOT
// statically import `posthog-js` here; the global is published by the
// existing PostHogProvider when the API key is configured. When PostHog
// is not loaded (test env, opted-out user, missing key) every call
// degrades to a no-op.

import type { InboxCacheClearEventPayload } from "./dexie-store";

export type InboxCacheEventName =
	| "inbox_cache_hit"
	| "inbox_cache_miss"
	| "inbox_cache_write_ms"
	| "inbox_cache_clear"
	| "inbox_cache_divergence"
	| "inbox_cache_selection_fresh_skip"
	| "inbox_thread_cache_read_empty_after_write"
	| "inbox_thread_direct_network_apply"
	// BORD-512 P2-C-1: bridge observability events.
	| "inbox_cache_bridge_queue_drop"
	| "inbox_cache_bridge_dispatch"
	| "inbox_cache_bridge_lru_evict";

// BORD-512 P2-C-1: exported string constants so call sites can stay
// in sync with the event name typedef without string-literal drift.
export const INBOX_CACHE_BRIDGE_QUEUE_DROP_EVENT =
	"inbox_cache_bridge_queue_drop" as const;
export const INBOX_CACHE_BRIDGE_DISPATCH_EVENT =
	"inbox_cache_bridge_dispatch" as const;
export const INBOX_CACHE_BRIDGE_LRU_EVICT_EVENT =
	"inbox_cache_bridge_lru_evict" as const;

export interface InboxCacheBridgeQueueDropProps {
	readonly workspace_id: string;
	readonly conversation_id: string;
	readonly queue_depth: number;
	readonly in_flight: number;
}

export interface InboxCacheBridgeDispatchProps {
	readonly workspace_id: string;
	readonly conversation_id: string;
	// BORD-781 P2-C-2: legacy single-number latency. Preserved for
	// existing dashboards. Now equal to `queue_wait_ms + sync_ms`.
	readonly latency_ms: number;
	// BORD-781 P2-C-2: split-phase latency + outcome. `queue_wait_ms`
	// is the time the lambda spent behind the bridge's concurrency
	// semaphore before runSync started; `sync_ms` is the time the
	// syncConversationMessages call itself took. Together they sum
	// to `latency_ms`. `outcome` distinguishes successful syncs
	// from errors (network failures, AbortError on dispose, etc.).
	readonly queue_wait_ms: number;
	readonly sync_ms: number;
	readonly outcome: "ok" | "error";
	// BORD-782 P2-C-3: whether the bridge event carried direct payload
	// rows (`message` / `conversation`). Tracks envelope rollout coverage
	// and fallback rates without sampling raw payload content.
	readonly payload_present: boolean;
	readonly payload_applied: boolean;
	readonly fallback_used: boolean;
	readonly sync_status: string;
}

// BORD-512 P2-C-1: LRU eviction of an entry from the bridge's per-
// conversation debounce map. Fires when the active conversation set
// exceeds LAST_DISPATCH_LRU_CAP. Use the rate of this event to size
// the cap: persistent eviction at a stable conversation count means
// the cap is too small.
export interface InboxCacheBridgeLruEvictProps {
	readonly workspace_id: string;
	readonly conversation_id: string;
	readonly map_size: number;
}

interface PostHogLike {
	capture: (event: string, properties?: Record<string, unknown>) => void;
}

interface PostHogWindow {
	posthog?: PostHogLike;
}

const getPostHog = (): PostHogLike | null => {
	if (typeof window === "undefined") return null;
	const ph = (window as unknown as PostHogWindow).posthog;
	if (!ph || typeof ph.capture !== "function") return null;
	return ph;
};

export const captureCacheEvent = (
	name: InboxCacheEventName,
	payload: Record<string, unknown> = {},
): void => {
	const ph = getPostHog();
	if (!ph) return;
	try {
		ph.capture(name, payload);
	} catch {
		// Defensive: PostHog SDK errors must never affect inbox UI.
	}
};

// Adapter for DexieInboxCacheStore.onClearEvent. Emits inbox_cache_clear
// with the schema-bump / manual / quota reason so we can alarm on
// unexpected wipes.
export const captureCacheClearEvent = (
	payload: InboxCacheClearEventPayload,
): void => {
	captureCacheEvent(
		"inbox_cache_clear",
		payload as unknown as Record<string, unknown>,
	);
};

// BORD-512 P2-C-1: typed helpers for bridge metrics. Keep the property
// shape stable; downstream PostHog dashboards key off these names.
export const captureBridgeQueueDrop = (
	props: InboxCacheBridgeQueueDropProps,
): void => {
	captureCacheEvent(
		INBOX_CACHE_BRIDGE_QUEUE_DROP_EVENT,
		props as unknown as Record<string, unknown>,
	);
};

export const captureBridgeDispatch = (
	props: InboxCacheBridgeDispatchProps,
): void => {
	captureCacheEvent(
		INBOX_CACHE_BRIDGE_DISPATCH_EVENT,
		props as unknown as Record<string, unknown>,
	);
};

export const captureBridgeLruEvict = (
	props: InboxCacheBridgeLruEvictProps,
): void => {
	captureCacheEvent(
		INBOX_CACHE_BRIDGE_LRU_EVICT_EVENT,
		props as unknown as Record<string, unknown>,
	);
};
