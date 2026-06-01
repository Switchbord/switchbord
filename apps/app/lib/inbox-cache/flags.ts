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
	// BORD-782 P2-C-3: when true, the realtime-cache bridge consumes
	// inline broadcast envelope payloads (`message` / `conversation`) and
	// writes them directly to the cache. Separate from `bridgeEnabled` so
	// the bridge can stay mounted while direct-apply remains rolled back.
	readonly bridgePayloadDirect: boolean;
	// BORD-780 P2-A: opt-in for the Dexie liveQuery thread pane. When
	// `true`, the thread pane subscribes to the cache via
	// `useLiveConversationMessages`, the selection-effect drops its
	// re-read-after-write apply dance, and the React-state copy in
	// `localConversations.messages` becomes the renderer fallback only
	// (used when the flag is off OR the store has no observable). Off
	// by default until dogfood signs off.
	readonly liveQuery: boolean;
}

interface InboxCacheWindowOverride {
	enable?: boolean;
	metrics?: boolean;
	bridgeEnabled?: boolean;
	bridgePayloadDirect?: boolean;
	liveQuery?: boolean;
}

declare global {
	interface Window {
		__inboxLocalCache?: InboxCacheWindowOverride;
	}
}

type RealtimeMode = "broadcast" | "cache" | "full";

// NOTE: Next.js inlines `process.env.NEXT_PUBLIC_*` ONLY when accessed as a
// static member expression. Dynamic indexing (`process.env[key]`) is NOT
// statically analyzable and resolves to `undefined` in the client bundle.
// We therefore read each flag with a literal property access here.

// Read with default ON: only `"false"` (case-insensitive) opts out.
const readDefaultOn = (raw: string | undefined): boolean => {
	if (typeof raw !== "string") return true;
	return raw.toLowerCase() !== "false";
};

// Read with default OFF: only `"true"` (case-insensitive) opts in.
const readDefaultOff = (raw: string | undefined): boolean => {
	if (typeof raw !== "string") return false;
	return raw.toLowerCase() === "true";
};

const resolveMode = (): RealtimeMode => {
	const raw = process.env.NEXT_PUBLIC_INBOX_REALTIME_MODE;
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
	let enabled =
		readDefaultOn(process.env.NEXT_PUBLIC_INBOX_LOCAL_CACHE_ENABLED) === false
			? false
			: base.enabled;
	let metrics =
		readDefaultOn(process.env.NEXT_PUBLIC_INBOX_LOCAL_CACHE_METRICS) === false
			? false
			: base.metrics;
	let bridgeEnabled = readDefaultOff(
		process.env.NEXT_PUBLIC_INBOX_BRIDGE_ENABLED,
	);
	let bridgePayloadDirect = readDefaultOff(
		process.env.NEXT_PUBLIC_INBOX_BRIDGE_PAYLOAD_DIRECT,
	);
	// BORD-780 P2-A: liveQuery is OFF by default. Set to "true" on the
	// Vercel project to enable on preview / production.
	let liveQuery = readDefaultOff(process.env.NEXT_PUBLIC_INBOX_LIVE_QUERY);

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
		if (typeof override.bridgePayloadDirect === "boolean") {
			bridgePayloadDirect = override.bridgePayloadDirect;
		}
		if (typeof override.liveQuery === "boolean") {
			liveQuery = override.liveQuery;
		}
	}
	return { enabled, metrics, bridgeEnabled, bridgePayloadDirect, liveQuery };
};
