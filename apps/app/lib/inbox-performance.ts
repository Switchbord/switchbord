// A sink the RUM reporter (lib/client-performance-reporter.ts) registers so
// custom inbox timing marks are ALSO beaconed to /api/telemetry/performance,
// not only console-logged in debug. One numeric value per mark, in ms.
export type InboxPerformanceReporterSink = (sample: {
	metric: string;
	value: number;
	unit: "ms";
}) => void;

type InboxPerformanceWindowOverride = {
	debug?: boolean;
	// Registered by the RUM reporter on mount; unset on SSR / when RUM disabled.
	reporterSink?: InboxPerformanceReporterSink;
};

declare global {
	interface Window {
		__inboxPerformance?: InboxPerformanceWindowOverride;
	}
}

// Register (or clear) the RUM sink. No-op on SSR. Returns an unregister fn.
export const registerInboxPerformanceReporterSink = (
	sink: InboxPerformanceReporterSink | null,
): (() => void) => {
	if (typeof window === "undefined") return () => {};
	window.__inboxPerformance = {
		...(window.__inboxPerformance ?? {}),
		reporterSink: sink ?? undefined,
	};
	return () => {
		if (typeof window === "undefined") return;
		if (window.__inboxPerformance) {
			window.__inboxPerformance.reporterSink = undefined;
		}
	};
};

const ALLOWED_PROPERTY_KEYS = new Set([
	"cache_mode",
	"cache_write_ms",
	"duration_ms",
	"fetch_ms",
	"json_ms",
	"message_count_bucket",
	"phase",
	"status",
	"total_ms",
]);

const REDACTED_PROPERTY_PATTERN =
	/(^|_)(workspace|conversation|contact|message|phone|email|name|body|text|id)(_|$)/i;

export type InboxPerformanceProperties = Record<string, unknown>;

export const getInboxPerformanceNow = (): number =>
	typeof performance !== "undefined" && typeof performance.now === "function"
		? performance.now()
		: Date.now();

export const bucketInboxPerformanceCount = (count: number): string => {
	if (!Number.isFinite(count) || count <= 0) return "0";
	if (count <= 10) return "1-10";
	if (count <= 50) return "11-50";
	if (count <= 200) return "51-200";
	if (count <= 1000) return "201-1000";
	return "1001+";
};

export const sanitizeInboxPerformanceProperties = (
	properties: InboxPerformanceProperties,
): Record<string, string | number | boolean> => {
	const safe: Record<string, string | number | boolean> = {};
	for (const [key, value] of Object.entries(properties)) {
		if (!ALLOWED_PROPERTY_KEYS.has(key)) continue;
		if (REDACTED_PROPERTY_PATTERN.test(key)) continue;
		if (
			typeof value === "string" ||
			typeof value === "number" ||
			typeof value === "boolean"
		) {
			safe[key] = value;
		}
	}
	return safe;
};

export const isInboxPerformanceDebugEnabled = (): boolean => {
	if (process.env.NEXT_PUBLIC_INBOX_PERF_DEBUG === "true") return true;
	return (
		typeof window !== "undefined" && window.__inboxPerformance?.debug === true
	);
};

export const captureInboxPerformance = (
	event: string,
	properties: InboxPerformanceProperties = {},
): void => {
	// Forward to the RUM reporter sink when one is registered, so custom inbox
	// timing marks land in client_performance_events alongside Web Vitals. This
	// is independent of debug logging (which stays gated + unchanged) and is
	// wrapped so a reporter failure can never break inbox rendering.
	if (typeof window !== "undefined") {
		const sink = window.__inboxPerformance?.reporterSink;
		if (typeof sink === "function") {
			try {
				const rawValue =
					properties.total_ms ?? properties.duration_ms ?? properties.fetch_ms;
				if (typeof rawValue === "number" && Number.isFinite(rawValue)) {
					sink({ metric: event, value: rawValue, unit: "ms" });
				}
			} catch {
				// Never let a telemetry sink error surface to the inbox.
			}
		}
	}

	if (!isInboxPerformanceDebugEnabled()) return;
	const safeProperties = sanitizeInboxPerformanceProperties(properties);
	console.debug("[inbox-perf]", event, safeProperties);
};

export const formatInboxServerTimingHeader = (
	measurements: Record<string, number>,
): string =>
	Object.entries(measurements)
		.filter(([, duration]) => Number.isFinite(duration) && duration >= 0)
		.map(([name, duration]) => {
			const safeName = name.replace(/[^a-zA-Z0-9_-]/g, "_");
			return `${safeName};dur=${Math.round(duration)}`;
		})
		.join(", ");
