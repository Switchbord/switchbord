"use client";

// BORD-PERF: client-side Real User Monitoring (RUM) reporter.
//
// Collects Web Vitals (onCLS/onFCP/onLCP/onINP/onTTFB) plus the existing custom
// inbox timing marks (bridged via lib/inbox-performance.ts registerInbox...Sink)
// into a buffer, then beacons them to POST /api/telemetry/performance on
// visibilitychange→hidden / pagehide and on a 15s periodic timer. The server
// re-normalizes `route` and enforces the PII-free / valid-vocabulary invariants
// — this module only sends coarse, non-identifying context.
//
// Everything here is best-effort and SSR-safe: every browser API access is
// guarded and wrapped so telemetry can never throw into the app.
//
// ── Configuration envs (all NEXT_PUBLIC_*, read at build time) ──────────────
//   NEXT_PUBLIC_PERF_RUM_ENABLED   kill switch. Report unless === "false".
//                                  (default ON.)
//   NEXT_PUBLIC_PERF_RUM_SAMPLE    sample rate 0..1 (default 1.0). Rolled once
//                                  per page load; either the whole page view is
//                                  sampled or none of it is.
//   NEXT_PUBLIC_APP_VERSION        release tag baked in next.config.ts; used to
//                                  pin a regression to a release. May be unset.

import {
	type InboxPerformanceReporterSink,
	registerInboxPerformanceReporterSink,
} from "@/lib/inbox-performance";

const TELEMETRY_ENDPOINT = "/api/telemetry/performance";
const PERIODIC_FLUSH_MS = 15_000;
const MAX_BUFFER = 50;

interface PerfSample {
	route: string;
	metric: string;
	value: number;
	unit?: "ms" | "score" | "count";
	rating?: "good" | "needs-improvement" | "poor" | null;
	navType?: string | null;
	deviceKind?: string | null;
	connectionType?: string | null;
	appVersion?: string | null;
	pageViewId?: string | null;
}

const isBrowser = (): boolean =>
	typeof window !== "undefined" && typeof document !== "undefined";

// ── Enable / sample gate ────────────────────────────────────────────────────
const isRumEnabled = (): boolean =>
	process.env.NEXT_PUBLIC_PERF_RUM_ENABLED !== "false";

const parseSampleRate = (): number => {
	const raw = process.env.NEXT_PUBLIC_PERF_RUM_SAMPLE;
	if (!raw) return 1.0;
	const parsed = Number.parseFloat(raw);
	if (!Number.isFinite(parsed)) return 1.0;
	return Math.min(1, Math.max(0, parsed));
};

// ── Coarse, PII-free context ────────────────────────────────────────────────
const guessDeviceKind = (): string => {
	try {
		const ua = navigator.userAgent ?? "";
		if (/\b(iPad|Tablet)\b/i.test(ua)) return "tablet";
		if (
			/Android/i.test(ua) &&
			!/Mobile/i.test(ua) &&
			typeof window.matchMedia === "function" &&
			window.matchMedia("(min-width: 768px)").matches
		) {
			return "tablet";
		}
		if (/Mobi|Android|iPhone|iPod/i.test(ua)) return "mobile";
		return "desktop";
	} catch {
		return "desktop";
	}
};

const readConnectionType = (): string | null => {
	try {
		const connection = (
			navigator as Navigator & {
				connection?: { effectiveType?: string };
			}
		).connection;
		const effectiveType = connection?.effectiveType;
		return typeof effectiveType === "string" ? effectiveType : null;
	} catch {
		return null;
	}
};

const readNavType = (): string | null => {
	try {
		const entries = performance.getEntriesByType(
			"navigation",
		) as PerformanceNavigationTiming[];
		const type = entries[0]?.type;
		return typeof type === "string" ? type : null;
	} catch {
		return null;
	}
};

const readAppVersion = (): string | null => {
	const version = process.env.NEXT_PUBLIC_APP_VERSION;
	return typeof version === "string" && version.length > 0 ? version : null;
};

// ── Reporter singleton ──────────────────────────────────────────────────────
let started = false;

export const startPerformanceReporter = (): (() => void) => {
	if (!isBrowser()) return () => {};
	if (started) return () => {};
	if (!isRumEnabled()) return () => {};
	if (Math.random() >= parseSampleRate()) return () => {};
	started = true;

	const pageViewId = (() => {
		try {
			return crypto.randomUUID();
		} catch {
			return null;
		}
	})();

	const context = {
		navType: readNavType(),
		deviceKind: guessDeviceKind(),
		connectionType: readConnectionType(),
		appVersion: readAppVersion(),
		pageViewId,
	};

	let buffer: PerfSample[] = [];

	const flush = () => {
		if (buffer.length === 0) return;
		const events = buffer;
		buffer = [];
		try {
			const payload = JSON.stringify({ events });
			const blob = new Blob([payload], { type: "application/json" });
			const sent =
				typeof navigator.sendBeacon === "function" &&
				navigator.sendBeacon(TELEMETRY_ENDPOINT, blob);
			if (!sent) {
				// Fallback: fire-and-forget fetch with keepalive. Never awaited.
				void fetch(TELEMETRY_ENDPOINT, {
					method: "POST",
					body: payload,
					keepalive: true,
					headers: { "Content-Type": "application/json" },
				}).catch(() => {});
			}
		} catch {
			// Best-effort — drop the batch rather than surface an error.
		}
	};

	const push = (sample: Omit<PerfSample, "route">) => {
		try {
			buffer.push({
				route: window.location.pathname,
				...context,
				...sample,
			});
			if (buffer.length >= MAX_BUFFER) flush();
		} catch {
			// no-op
		}
	};

	// ── Web Vitals ────────────────────────────────────────────────────────
	// Imported dynamically so web-vitals is never pulled into the SSR bundle.
	void import("web-vitals")
		.then(({ onCLS, onFCP, onLCP, onINP, onTTFB }) => {
			const report =
				(name: string) => (metric: { value: number; rating?: string }) => {
					const lower = name.toLowerCase();
					push({
						metric: lower,
						value: metric.value,
						unit: name === "CLS" ? "score" : "ms",
						rating: (metric.rating as PerfSample["rating"] | undefined) ?? null,
					});
				};
			onCLS(report("CLS"));
			onFCP(report("FCP"));
			onLCP(report("LCP"));
			onINP(report("INP"));
			onTTFB(report("TTFB"));
		})
		.catch(() => {});

	// ── Navigation timing ───────────────────────────────────────────────────
	// BORD-999: onTTFB reports responseStart only, so the window between the
	// first byte and first paint was invisible. On /inbox the document streams a
	// shell, stalls ~1s awaiting page data, then flushes the rest: responseStart
	// ~40ms but responseEnd ~1350ms. Without responseEnd the server stall reads
	// as client-boot cost. Emit the document milestones so the pre-paint window
	// is attributable in RUM.
	const reportNavTiming = () => {
		try {
			const [nav] = performance.getEntriesByType(
				"navigation",
			) as PerformanceNavigationTiming[];
			if (!nav) return;
			for (const [metric, value] of [
				["nav_response_end", nav.responseEnd],
				["nav_dom_interactive", nav.domInteractive],
				["nav_dom_content_loaded", nav.domContentLoadedEventEnd],
			] as const) {
				// 0 means "not reached yet" for these fields — never report it.
				if (Number.isFinite(value) && value > 0) {
					push({ metric, value, unit: "ms" });
				}
			}
		} catch {
			// no-op
		}
	};
	// domContentLoadedEventEnd is only settled once DOMContentLoaded has fired.
	if (document.readyState === "loading") {
		document.addEventListener("DOMContentLoaded", reportNavTiming, {
			once: true,
		});
	} else {
		reportNavTiming();
	}

	// ── Bridge custom inbox marks ───────────────────────────────────────────
	const sink: InboxPerformanceReporterSink = (sample) => {
		if (!Number.isFinite(sample.value)) return;
		push({ metric: sample.metric, value: sample.value, unit: sample.unit });
	};
	const unregisterSink = registerInboxPerformanceReporterSink(sink);

	// ── Flush triggers ───────────────────────────────────────────────────────
	const onVisibilityChange = () => {
		if (document.visibilityState === "hidden") flush();
	};
	const onPageHide = () => flush();
	document.addEventListener("visibilitychange", onVisibilityChange);
	window.addEventListener("pagehide", onPageHide);
	const interval = window.setInterval(() => {
		if (buffer.length > 0) flush();
	}, PERIODIC_FLUSH_MS);

	return () => {
		document.removeEventListener("visibilitychange", onVisibilityChange);
		window.removeEventListener("pagehide", onPageHide);
		window.clearInterval(interval);
		unregisterSink();
		flush();
		started = false;
	};
};
