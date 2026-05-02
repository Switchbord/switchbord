// BORD-512: kill-switch flags for the inbox local cache.
//
// Two independent gates:
//   - inboxLocalCacheEnabled        → "serve cached page first" behaviour
//   - inboxLocalCacheMetricsEnabled → shadow-mode harness + PostHog events
//
// Both default OFF. Production reads the env vars below; dev/test can
// flip a window override (`window.__inboxLocalCache.enable / .metrics`)
// without rebuilding.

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

const readEnv = (key: string): boolean => {
	const value = process.env[key];
	return typeof value === "string" && value.toLowerCase() === "true";
};

export const getInboxCacheFlags = (): InboxCacheFlags => {
	let enabled = readEnv(ENABLED_ENV);
	let metrics = readEnv(METRICS_ENV);
	if (typeof window !== "undefined" && window.__inboxLocalCache) {
		const override = window.__inboxLocalCache;
		if (typeof override.enable === "boolean") {
			enabled = enabled || override.enable;
		}
		if (typeof override.metrics === "boolean") {
			metrics = metrics || override.metrics;
		}
	}
	return { enabled, metrics };
};
