// BORD-512 / BORD-513: kill-switch flags for the inbox local cache.
//
// Single env gate: NEXT_PUBLIC_INBOX_REALTIME_MODE
//   - "broadcast" → enabled:false, metrics:false (broadcast-only, no Dexie)
//   - "cache"     → enabled:true,  metrics:true  (Dexie active, shadow metrics on)
//   - "full"      → enabled:true,  metrics:true  (same as cache for now, placeholder)
//
// Default is "cache" when the env var is missing/empty (Dexie ON).
//
// Legacy overrides: if NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED or
// NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS are explicitly "false", they still
// take precedence so existing operator config keeps working.
//
// Dev/test: window.__inboxLocalCache.enable / .metrics override at runtime.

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

type RealtimeMode = "broadcast" | "cache" | "full";

const MODE_ENV = "NEXT_PUBLIC_INBOX_REALTIME_MODE";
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

const resolveMode = (): RealtimeMode => {
	const raw = process.env[MODE_ENV];
	if (raw === "broadcast" || raw === "cache" || raw === "full") return raw;
	return "cache";
};

const modeToFlags = (mode: RealtimeMode): InboxCacheFlags => {
	switch (mode) {
		case "broadcast":
			return { enabled: false, metrics: false };
		case "cache":
		case "full":
			return { enabled: true, metrics: true };
	}
};

export const getInboxCacheFlags = (): InboxCacheFlags => {
	const base = modeToFlags(resolveMode());

	// Legacy per-flag overrides: explicit "false" still wins.
	let enabled = readEnvDefaultOn(ENABLED_ENV) === false ? false : base.enabled;
	let metrics = readEnvDefaultOn(METRICS_ENV) === false ? false : base.metrics;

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
