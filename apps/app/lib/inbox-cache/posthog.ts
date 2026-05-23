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
	| "inbox_thread_direct_network_apply";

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
