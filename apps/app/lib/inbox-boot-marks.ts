// BORD-995: inbox boot RUM marks — nav-start-relative total_ms waterfalls.
// Allowlists (route + DB adapter) already accept these metric names; this module
// is the client emission surface so FCP diagnosis is no longer blind between
// navigationStart and inbox_mount / first thread paint.

import {
	captureInboxPerformance,
	getInboxPerformanceNow,
	type InboxPerformanceProperties,
} from "@/lib/inbox-performance";

/** Emit a mark with total_ms = ms since navigationStart (performance.now()). */
export const markInboxBoot = (
	metric: string,
	properties: InboxPerformanceProperties = {},
): void => {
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
