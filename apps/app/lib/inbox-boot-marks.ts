// BORD-995: inbox boot RUM marks — nav-start-relative total_ms waterfalls +
// long-tail forensics (visibility, longtasks, selection-relative deltas, hydrate path).
// Allowlists (route + DB adapter) MUST include every metric name emitted here.

import {
	captureInboxPerformance,
	getInboxPerformanceNow,
	type InboxPerformanceProperties,
} from "@/lib/inbox-performance";

// ── Selection-relative clock ────────────────────────────────────────────────
// Absolute performance.now() on long-lived tabs is session age (minutes–hours).
// Pair conversation_open with a module-level open timestamp so later marks can
// also emit *_delta metrics whose VALUE is open→event ms.

let lastConversationOpenAtMs: number | null = null;
let lastConversationOpenId: string | null = null;

export const resetInboxSelectionClockForTests = (): void => {
	lastConversationOpenAtMs = null;
	lastConversationOpenId = null;
};

export const noteInboxConversationOpen = (conversationId: string): number => {
	const now = getInboxPerformanceNow();
	if (conversationId) {
		lastConversationOpenAtMs = now;
		lastConversationOpenId = conversationId;
	}
	return now;
};

export const msSinceInboxConversationOpen = (
	conversationId?: string,
): number | null => {
	if (lastConversationOpenAtMs === null) return null;
	if (
		conversationId &&
		lastConversationOpenId &&
		conversationId !== lastConversationOpenId
	) {
		return null;
	}
	const delta = getInboxPerformanceNow() - lastConversationOpenAtMs;
	return Number.isFinite(delta) && delta >= 0 ? delta : null;
};

// ── Visibility + longtask observers ─────────────────────────────────────────

type LongtaskSnapshot = { count: number; maxMs: number };

let longtaskObserver: PerformanceObserver | null = null;
let longtaskCount = 0;
let longtaskMaxMs = 0;
let longtaskListening = false;
let wasHiddenSinceNav = false;
let visibilityListening = false;

const isBrowser = (): boolean =>
	typeof window !== "undefined" && typeof document !== "undefined";

/** Start observing longtasks + visibility once per page (SSR-safe, best-effort). */
export const ensureInboxBootObservers = (): void => {
	if (!isBrowser()) return;

	if (!visibilityListening) {
		visibilityListening = true;
		try {
			if (document.visibilityState === "hidden") {
				wasHiddenSinceNav = true;
			}
			document.addEventListener(
				"visibilitychange",
				() => {
					if (document.visibilityState === "hidden") {
						wasHiddenSinceNav = true;
					}
				},
				{ passive: true },
			);
		} catch {
			// ignore
		}
	}

	if (longtaskListening) return;
	longtaskListening = true;
	try {
		if (typeof PerformanceObserver === "undefined") return;
		// longtask is not in every browser's entryType union; feature-detect.
		const supported =
			typeof PerformanceObserver.supportedEntryTypes !== "undefined"
				? PerformanceObserver.supportedEntryTypes.includes("longtask")
				: true;
		if (!supported) return;
		longtaskObserver = new PerformanceObserver((list) => {
			for (const entry of list.getEntries()) {
				longtaskCount += 1;
				const dur = entry.duration;
				if (Number.isFinite(dur) && dur > longtaskMaxMs) {
					longtaskMaxMs = dur;
				}
			}
		});
		longtaskObserver.observe({
			type: "longtask",
			buffered: true,
		} as PerformanceObserverInit);
	} catch {
		longtaskObserver = null;
	}
};

export const getInboxVisibilityState = (): "visible" | "hidden" | "unknown" => {
	if (!isBrowser()) return "unknown";
	try {
		const state = document.visibilityState;
		if (state === "hidden") return "hidden";
		if (state === "visible") return "visible";
		return "unknown";
	} catch {
		return "unknown";
	}
};

export const getInboxWasHiddenSinceNav = (): boolean => wasHiddenSinceNav;

export const getInboxLongtaskSnapshot = (): LongtaskSnapshot => ({
	count: longtaskCount,
	maxMs: Math.round(longtaskMaxMs),
});

/** Test-only reset for observers/counters. */
export const resetInboxBootObserversForTests = (): void => {
	try {
		longtaskObserver?.disconnect();
	} catch {
		// ignore
	}
	longtaskObserver = null;
	longtaskCount = 0;
	longtaskMaxMs = 0;
	longtaskListening = false;
	wasHiddenSinceNav = false;
	visibilityListening = false;
};

const hydratePathMetric = (path: "cache" | "network" | "reconcile"): string => {
	switch (path) {
		case "cache":
			return "thread_hydrated_cache";
		case "network":
			return "thread_hydrated_network";
		case "reconcile":
			return "thread_hydrated_reconcile";
	}
};

/** Emit a mark with total_ms = ms since navigationStart (performance.now()). */
export const markInboxBoot = (
	metric: string,
	properties: InboxPerformanceProperties = {},
): void => {
	ensureInboxBootObservers();
	captureInboxPerformance(metric, {
		...properties,
		total_ms: Math.round(getInboxPerformanceNow()),
	});
};

/**
 * Gate for inbox_render_model — it floods RUM (~0ms median, ~99% of rows).
 * Report when duration_ms >= 8 (interesting work) OR approx 1% sample of the
 * fast path so we still see a baseline without drowning the table.
 */
export const shouldReportInboxRenderModel = (durationMs: number): boolean => {
	if (!Number.isFinite(durationMs) || durationMs < 0) return false;
	if (durationMs >= 8) return true;
	return Math.random() < 0.01;
};

/** Track the last conversation id that already emitted `metric` (once per id). */
export const markInboxBootOncePerId = (
	lastIdRef: { current: string | null },
	conversationId: string,
	metric: string,
	properties: InboxPerformanceProperties = {},
): boolean => {
	if (!conversationId || lastIdRef.current === conversationId) return false;
	lastIdRef.current = conversationId;
	markInboxBoot(metric, properties);
	return true;
};

/** Once-per-page-view guard. Returns true and runs mark on first call. */
export const markInboxBootOnce = (
	firedRef: { current: boolean },
	metric: string,
	properties: InboxPerformanceProperties = {},
): boolean => {
	if (firedRef.current) return false;
	firedRef.current = true;
	markInboxBoot(metric, properties);
	return true;
};

/**
 * First paint of workspace chrome — shell_rendered + visibility + longtask companions.
 * Companion marks use count/ms values (not nav-start totals) so RUM can filter bg tabs
 * and prove main-thread locking without a schema migration.
 */
export const markInboxShellRenderedOnce = (
	firedRef: { current: boolean },
	properties: InboxPerformanceProperties = {},
): boolean => {
	if (firedRef.current) return false;
	firedRef.current = true;
	ensureInboxBootObservers();

	const visibility = getInboxVisibilityState();
	const wasHidden = getInboxWasHiddenSinceNav();
	const longtasks = getInboxLongtaskSnapshot();

	markInboxBoot("shell_rendered", {
		...properties,
		// phase carries a tiny coarse tag for debug logs (sanitized allowlist).
		phase: visibility === "hidden" || wasHidden ? "hidden" : "visible",
	});

	// value 1 = tab was hidden at least once before shell (or is hidden now).
	captureInboxPerformance("boot_hidden", {
		// sink prefers total_ms|duration_ms|fetch_ms — use duration_ms as count carrier.
		duration_ms: wasHidden || visibility === "hidden" ? 1 : 0,
	});
	captureInboxPerformance("boot_longtask_count", {
		duration_ms: longtasks.count,
	});
	if (longtasks.maxMs > 0) {
		captureInboxPerformance("boot_longtask_max", {
			duration_ms: longtasks.maxMs,
		});
	}
	return true;
};

/**
 * conversation_open: nav-start total_ms (legacy waterfall) + start selection clock.
 * Also emits conversation_open_delta with value=0 so joins still have the row family.
 */
export const markInboxConversationOpenOncePerId = (
	lastIdRef: { current: string | null },
	conversationId: string,
	properties: InboxPerformanceProperties = {},
): boolean => {
	if (!conversationId || lastIdRef.current === conversationId) return false;
	lastIdRef.current = conversationId;
	noteInboxConversationOpen(conversationId);
	markInboxBoot("conversation_open", properties);
	// Relative family baseline — always 0 at the open instant.
	captureInboxPerformance("conversation_open_delta", { duration_ms: 0 });
	return true;
};

/**
 * Selection-scoped mark: emits history nav-start total_ms metric AND a *_delta
 * companion whose value is ms since the matching conversation_open.
 */
export const markInboxSelectionOncePerId = (
	lastIdRef: { current: string | null },
	conversationId: string,
	metric: "thread_shell_rendered" | "cache_paint" | "thread_hydrated",
	properties: InboxPerformanceProperties = {},
	options?: { hydratePath?: "cache" | "network" | "reconcile" },
): boolean => {
	if (!conversationId || lastIdRef.current === conversationId) return false;
	lastIdRef.current = conversationId;

	const delta = msSinceInboxConversationOpen(conversationId);
	markInboxBoot(metric, properties);

	const deltaMetric = `${metric}_delta`;
	if (delta !== null) {
		captureInboxPerformance(deltaMetric, {
			duration_ms: Math.round(delta),
		});
	}

	if (metric === "thread_hydrated" && options?.hydratePath) {
		const pathMetric = hydratePathMetric(options.hydratePath);
		// Path-specific series: value is selection-relative when known, else nav-start.
		if (delta !== null) {
			captureInboxPerformance(pathMetric, {
				duration_ms: Math.round(delta),
			});
		} else {
			markInboxBoot(pathMetric, properties);
		}
	}
	return true;
};
