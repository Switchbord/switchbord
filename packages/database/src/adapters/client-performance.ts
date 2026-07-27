import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

// BORD-PERF: durable Real User Monitoring (RUM) ingest adapter.
//
// Writes PII-free Web Vitals + custom timing marks into
// public.client_performance_events (migration 20260708120000). The endpoint
// that calls this (POST /api/telemetry/performance) beacons per-page-view
// samples from the browser. This adapter is the last line of defence for the
// PII-free / valid-vocabulary invariants baked into the migration's CHECK
// constraints — it whitelists metric/unit/rating, clamps value, and truncates
// route, dropping (rather than throwing on) invalid rows so a single bad sample
// can never poison a whole beacon batch or error-spam telemetry.

// Max rows accepted per beacon. Extra events are silently dropped — telemetry
// is best-effort and must never surface an error to the user.
const MAX_EVENTS_PER_CALL = 50;

// route text check (length <= 256) in the migration.
const MAX_ROUTE_LENGTH = 256;

export type ClientPerformanceUnit = "ms" | "score" | "count";
export type ClientPerformanceRating = "good" | "needs-improvement" | "poor";

// Fixed metric vocabulary. MUST stay in lockstep with:
//   - apps/app/app/api/telemetry/performance/route.ts ALLOWED_METRICS
//   - every captureInboxPerformance(event, …) call site, which sinks via the
//     RUM reporter into this adapter. A metric present client-side / on the
//     route but missing here is silently dropped (204) and never lands in
//     client_performance_events — that is exactly how inbox_mount vanished
//     for a week after v0.18.92–v0.18.94. When adding a mark, update BOTH
//     allowlists in the SAME PR, then verify with:
//       select distinct metric from public.client_performance_events;
const ALLOWED_METRICS = new Set<string>([
	// Web Vitals
	"ttfb",
	"fcp",
	"lcp",
	"cls",
	"inp",
	"fid",
	// Custom inbox marks (planned / previously documented)
	"shell_rendered",
	"list_rendered",
	"thread_shell_rendered",
	"thread_hydrated",
	"conversation_open",
	"cache_paint",
	"route_transition",
	// Live captureInboxPerformance event names (v0.18.92+)
	"inbox_mount",
	"inbox_render_model",
	"inbox_thread_direct_fetch",
	"inbox_thread_state_apply",
	// BORD-995 hardening (v0.18.134+): long-tail forensics companions
	// Selection-relative deltas (value = ms since conversation_open)
	"conversation_open_delta",
	"thread_shell_rendered_delta",
	"cache_paint_delta",
	"thread_hydrated_delta",
	// Hydrate path series (value = selection-relative when known)
	"thread_hydrated_cache",
	"thread_hydrated_network",
	"thread_hydrated_reconcile",
	// Boot companions (value = count / ms / 0|1) — folder bg-tab vs real blocks
	"boot_hidden",
	"boot_longtask_count",
	"boot_longtask_max",
	// BORD-999 (v0.18.136+): document/navigation milestones. onTTFB only covers
	// responseStart, which hid a ~1s server stall between first byte and paint.
	"nav_response_end",
	"nav_dom_interactive",
	"nav_dom_content_loaded",
]);

const ALLOWED_UNITS = new Set<ClientPerformanceUnit>(["ms", "score", "count"]);
const ALLOWED_RATINGS = new Set<ClientPerformanceRating>([
	"good",
	"needs-improvement",
	"poor",
]);

export interface ClientPerformanceEventInput {
	workspaceId: string;
	route: string;
	metric: string;
	value: number;
	unit?: ClientPerformanceUnit;
	rating?: ClientPerformanceRating | null;
	navType?: string | null;
	deviceKind?: string | null;
	connectionType?: string | null;
	appVersion?: string | null;
	pageViewId?: string | null;
}

interface ClientPerformanceEventRow {
	workspace_id: string;
	route: string;
	metric: string;
	value: number;
	unit: ClientPerformanceUnit;
	rating: ClientPerformanceRating | null;
	nav_type: string | null;
	device_kind: string | null;
	connection_type: string | null;
	app_version: string | null;
	page_view_id: string | null;
}

const trimmedOrNull = (value: string | null | undefined): string | null => {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	return trimmed.length > 0 ? trimmed : null;
};

// Truncate a coarse bucket-like text column to a sane length so a hostile /
// buggy client can't bloat the row. Not PII-bearing by contract, but bounded.
const boundedOrNull = (
	value: string | null | undefined,
	max: number,
): string | null => {
	const trimmed = trimmedOrNull(value);
	if (!trimmed) return null;
	return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
};

// Map one input to a DB row, or null if it violates a migration invariant.
const toRow = (
	event: ClientPerformanceEventInput,
): ClientPerformanceEventRow | null => {
	const workspaceId = trimmedOrNull(event.workspaceId);
	if (!workspaceId) return null;

	const route = trimmedOrNull(event.route);
	if (!route) return null;

	const metric = trimmedOrNull(event.metric)?.toLowerCase();
	if (!metric || !ALLOWED_METRICS.has(metric)) return null;

	if (typeof event.value !== "number" || !Number.isFinite(event.value)) {
		return null;
	}
	// migration: value >= 0
	const value = Math.max(0, event.value);

	const unit: ClientPerformanceUnit =
		event.unit && ALLOWED_UNITS.has(event.unit) ? event.unit : "ms";

	const rating: ClientPerformanceRating | null =
		event.rating && ALLOWED_RATINGS.has(event.rating) ? event.rating : null;

	return {
		workspace_id: workspaceId,
		route: route.slice(0, MAX_ROUTE_LENGTH),
		metric,
		value,
		unit,
		rating,
		nav_type: boundedOrNull(event.navType, 32),
		device_kind: boundedOrNull(event.deviceKind, 16),
		connection_type: boundedOrNull(event.connectionType, 16),
		app_version: boundedOrNull(event.appVersion, 64),
		page_view_id: trimmedOrNull(event.pageViewId),
	};
};

/**
 * Batch-insert client performance events. Best-effort telemetry:
 *  - caps the batch at MAX_EVENTS_PER_CALL (extra events silently dropped),
 *  - drops individual rows that violate the migration's CHECK invariants
 *    (unknown metric/unit/rating, empty route, non-finite value) rather than
 *    throwing, so one bad sample can never fail the whole beacon,
 *  - returns the number of rows actually inserted.
 */
export const insertClientPerformanceEvents = async (
	admin: SupabaseClient<Database>,
	events: readonly ClientPerformanceEventInput[],
): Promise<{ inserted: number }> => {
	const rows = events
		.slice(0, MAX_EVENTS_PER_CALL)
		.map(toRow)
		.filter((row): row is ClientPerformanceEventRow => row !== null);

	if (rows.length === 0) return { inserted: 0 };

	// The generated Database types will NOT have this new table yet (additive
	// migration lands ahead of a types refresh) — cast via `any`, mirroring the
	// gb-agent-settings.ts / template-header-image route pattern.
	// biome-ignore lint/suspicious/noExplicitAny: generated types lag this additive migration
	const result = await (admin as any)
		.from("client_performance_events")
		.insert(rows);
	if (result.error) {
		throw new Error(
			`insert client performance events failed: ${result.error.message}`,
		);
	}

	return { inserted: rows.length };
};
