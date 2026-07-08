"use client";

import { useEffect } from "react";
import { startPerformanceReporter } from "@/lib/client-performance-reporter";

/**
 * BORD-PERF: mounts the client Real User Monitoring reporter.
 *
 * Renders nothing. On mount (client only) it starts the Web Vitals + custom
 * inbox timing-mark collector, which beacons page-load timings to
 * /api/telemetry/performance. Gated by NEXT_PUBLIC_PERF_RUM_ENABLED (kill
 * switch) + NEXT_PUBLIC_PERF_RUM_SAMPLE (sample rate); fully SSR-safe and
 * best-effort — it never throws into the app.
 */
export const PerformanceReporter = (): null => {
	useEffect(() => {
		const stop = startPerformanceReporter();
		return stop;
	}, []);
	return null;
};
