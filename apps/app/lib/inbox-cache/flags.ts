// BORD-512 / BORD-513: kill-switch flags for the inbox local cache.
//
// Two independent gates:
//   - inboxLocalCacheEnabled        → "serve cached page first" behaviour
//   - inboxLocalCacheMetricsEnabled → shadow-mode harness + PostHog events
//
// Production default — both ON, opt-out via env. Pre-flip behaviour was
// both OFF; we flipped to ON as part of the BORD-508 rollout decision
// (see CHANGELOG v0.15.x). Operators or specific workspaces can still
// disable via NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED=false /
// NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS=false. Dev/test keep the
// `window.__inboxLocalCache.enable / .metrics` override.

export interface InboxCacheFlags {
	readonly enabled: boolean;
	readonly metrics: boolean;
}

interface InboxCacheWindowOverride {
	enable?: boolean;
	metrics?: boolean;
}

declare global {
	interface Window {
		__inboxLocalCache?: InboxCacheWindowOverride;
	}
}

const ENABLED_ENV = "NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED";
const METRICS_ENV = "NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS";

// Read env var with default ON. We only opt out when the env is
// explicitly "false" (case-insensitive). Missing / empty / any other
// value is treated as ON, matching the rollout decision.
const readEnvDefaultOn = (key: string): boolean => {
	const value = process.env[key];
	if (typeof value !== "string") return true;
	return value.toLowerCase() !== "false";
};

export const getInboxCacheFlags = (): InboxCacheFlags => {
	let enabled = readEnvDefaultOn(ENABLED_ENV);
	let metrics = readEnvDefaultOn(METRICS_ENV);
	if (typeof window !== "undefined" && window.__inboxLocalCache) {
		const override = window.__inboxLocalCache;
		if (typeof override.enable === "boolean") {
			enabled = override.enable;
		}
		if (typeof override.metrics === "boolean") {
			metrics = override.metrics;
		}
	}
	return { enabled, metrics };
};
