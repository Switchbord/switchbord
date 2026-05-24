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
//
// BORD-512 P2-C-1: NEXT_PUBLIC_INBOX_BRIDGE_ENABLED is a SECOND kill switch
// scoped specifically to the realtime → cache bridge (the queue-bounded
// fan-out that dispatches broadcasts into syncConversationMessages). It
// defaults to OFF for the initial rollout so we can flip it on without
// pushing a code change. It only has an effect when the broader cache is
// enabled — bridge runs inside the cache layer.

export interface InboxCacheFlags {
	readonly enabled: boolean;
	readonly metrics: boolean;
	readonly bridgeEnabled: boolean;
}

interface InboxCacheWindowOverride {
	enable?: boolean;
	metrics?: boolean;
	bridgeEnabled?: boolean;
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
const BRIDGE_ENABLED_ENV = "NEXT_PUBLIC_INBOX_BRIDGE_ENABLED";

// Read env var with default ON. We only opt out when the env is
// explicitly "false" (case-insensitive). Missing / empty / any other
// value is treated as ON, matching the rollout decision.
const readEnvDefaultOn = (key: string): boolean => {
	const value = process.env[key];
	if (typeof value !== "string") return true;
	return value.toLowerCase() !== "false";
};

// BORD-512 P2-C-1: bridge defaults OFF. Only "true" (case-insensitive)
// opts in. Anything else (missing, empty, "false", junk) → false.
const readEnvDefaultOff = (key: string): boolean => {
	const value = process.env[key];
	if (typeof value !== "string") return false;
	return value.toLowerCase() === "true";
};

const resolveMode = (): RealtimeMode => {
	const raw = process.env[MODE_ENV];
	if (raw === "broadcast" || raw === "cache" || raw === "full") return raw;
	return "cache";
};

const modeToFlags = (
	mode: RealtimeMode,
): Pick<InboxCacheFlags, "enabled" | "metrics"> => {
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
	let bridgeEnabled = readEnvDefaultOff(BRIDGE_ENABLED_ENV);

	if (typeof window !== "undefined" && window.__inboxLocalCache) {
		const override = window.__inboxLocalCache;
		if (typeof override.enable === "boolean") {
			enabled = override.enable;
		}
		if (typeof override.metrics === "boolean") {
			metrics = override.metrics;
		}
		if (typeof override.bridgeEnabled === "boolean") {
			bridgeEnabled = override.bridgeEnabled;
		}
	}
	return { enabled, metrics, bridgeEnabled };
};
