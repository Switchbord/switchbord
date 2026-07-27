import { auth } from "@repo/auth/server";
import type { ClientPerformanceEventInput } from "@repo/database";
import {
	createAdminClient,
	insertClientPerformanceEvents,
} from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

// BORD-PERF: PII-free Real User Monitoring ingest.
//
// The browser reporter (lib/client-performance-reporter.ts) buffers Web Vitals
// + custom inbox timing marks and flushes them here via navigator.sendBeacon on
// visibilitychange/pagehide. Because it is a beacon, the body may arrive with
// Content-Type text/plain (sendBeacon default for a Blob) OR application/json —
// we read the raw text and JSON.parse it defensively.
//
// TELEMETRY MUST NEVER ERROR-SPAM. Every path that could reject a legitimate
// beacon (unauthenticated, no active workspace, validation drop, empty batch)
// returns 204 No Content and swallows silently. Only a truly malformed request
// (body that can't even be parsed) gets a 400. Nothing here can throw to the
// user.
export const runtime = "nodejs";
export const maxDuration = 10;

const MAX_EVENTS = 50;

// Mirror the adapter vocabulary in packages/database/.../client-performance.ts.
// Anything outside this is dropped with a silent 204 (telemetry never
// error-spams). Keep BOTH lists in lockstep with every
// captureInboxPerformance(event, …) call site — a metric allowed here but
// dropped in the adapter (or vice versa) produces zero rows forever. That is
// how inbox_mount shipped in v0.18.92, route-allowlisted in v0.18.94, and
// STILL never landed: the adapter hung onto the pre-diagnostic vocabulary.
// When adding a mark, update BOTH allowlists in the SAME PR, then verify:
//   select distinct metric from public.client_performance_events;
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
	"conversation_open_delta",
	"thread_shell_rendered_delta",
	"cache_paint_delta",
	"thread_hydrated_delta",
	"thread_hydrated_cache",
	"thread_hydrated_network",
	"thread_hydrated_reconcile",
	"boot_hidden",
	"boot_longtask_count",
	"boot_longtask_max",
	// BORD-999 (v0.18.136+): document/navigation milestones. onTTFB only covers
	// responseStart, which hid a ~1s server stall between first byte and paint.
	"nav_response_end",
	"nav_dom_interactive",
	"nav_dom_content_loaded",
]);

const eventSchema = z.object({
	route: z.string().min(1).max(2048),
	metric: z.string().min(1).max(64),
	value: z.number().finite(),
	unit: z.enum(["ms", "score", "count"]).optional(),
	rating: z.enum(["good", "needs-improvement", "poor"]).nullish(),
	navType: z.string().max(64).nullish(),
	deviceKind: z.string().max(32).nullish(),
	connectionType: z.string().max(32).nullish(),
	appVersion: z.string().max(64).nullish(),
	pageViewId: z.string().max(64).nullish(),
});

const bodySchema = z.object({
	events: z.array(eventSchema).max(MAX_EVENTS),
});

const noContent = () => new NextResponse(null, { status: 204 });

// Normalize a raw client path into a PII-free route TEMPLATE, server-side. The
// client sends location.pathname raw; we (re)strip any query/hash, collapse
// UUIDs and long numeric id segments to `[id]`, and bound the length. This is a
// hard PII boundary — never trust the client's normalization.
const UUID_SEGMENT =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LONG_NUMERIC_SEGMENT = /^\d{5,}$/;

export const normalizeRoute = (rawRoute: string): string => {
	let path = rawRoute.trim();
	// Strip query string and fragment.
	const queryIndex = path.search(/[?#]/);
	if (queryIndex >= 0) path = path.slice(0, queryIndex);
	// Also handle a full URL being passed by mistake — keep only the pathname.
	if (/^https?:\/\//i.test(path)) {
		try {
			path = new URL(path).pathname;
		} catch {
			// leave as-is; segment collapsing below still bounds it
		}
	}
	if (path.length === 0) path = "/";
	const normalized = path
		.split("/")
		.map((segment) => {
			if (segment.length === 0) return segment;
			if (UUID_SEGMENT.test(segment)) return "[id]";
			if (LONG_NUMERIC_SEGMENT.test(segment)) return "[id]";
			return segment;
		})
		.join("/");
	// Collapse trailing slash (except root) and bound to the column length.
	const trimmed =
		normalized.length > 1 && normalized.endsWith("/")
			? normalized.slice(0, -1)
			: normalized;
	return trimmed.slice(0, 256);
};

const parseBody = async (request: Request): Promise<unknown | null> => {
	// sendBeacon Blob defaults to text/plain; also tolerate application/json.
	const raw = await request.text().catch(() => "");
	if (!raw) return null;
	try {
		return JSON.parse(raw);
	} catch {
		return null;
	}
};

export const POST = async (request: Request): Promise<NextResponse> => {
	try {
		// ── Auth / workspace resolution ──────────────────────────────────────
		// Never error-spam: an unauthenticated or workspaceless beacon is simply
		// dropped with 204 (telemetry is best-effort, not a protected mutation).
		let workspaceId: string | null = null;
		try {
			const authState = await auth();
			if (authState.userId) {
				const access = await resolveOperatorWorkspaceAccessForRequest({
					userId: authState.userId,
					email: authState.user?.email,
					emailConfirmed: Boolean(authState.user?.email_confirmed_at),
					request,
				});
				if (access.status === "active" && access.workspace) {
					workspaceId = access.workspace.id;
				}
			}
		} catch {
			// Auth failure → swallow. Telemetry must never surface an error.
			return noContent();
		}
		if (!workspaceId) return noContent();

		// ── Body parse ───────────────────────────────────────────────────────
		const parsed = await parseBody(request);
		if (parsed === null) {
			// Truly malformed request (unparseable body): the ONE 4xx we allow.
			return NextResponse.json({ error: "malformed" }, { status: 400 });
		}

		const validation = bodySchema.safeParse(parsed);
		if (!validation.success) {
			// Shape mismatch — drop silently, do not 4xx a telemetry beacon.
			return noContent();
		}

		// ── Normalize + whitelist, then insert ───────────────────────────────
		const events: ClientPerformanceEventInput[] = [];
		for (const event of validation.data.events) {
			const metric = event.metric.toLowerCase();
			if (!ALLOWED_METRICS.has(metric)) continue; // drop invalid metric
			events.push({
				workspaceId,
				route: normalizeRoute(event.route),
				metric,
				value: event.value,
				unit: event.unit,
				rating: event.rating ?? null,
				navType: event.navType ?? null,
				deviceKind: event.deviceKind ?? null,
				connectionType: event.connectionType ?? null,
				appVersion: event.appVersion ?? null,
				pageViewId: event.pageViewId ?? null,
			});
		}

		if (events.length > 0) {
			await insertClientPerformanceEvents(createAdminClient(), events);
		}
		return noContent();
	} catch (error) {
		// Absolute last resort: a telemetry insert failure must never surface to
		// the user or trigger a client retry storm. Log and swallow with 204.
		console.warn(
			`[telemetry/performance] ingest failed: ${
				error instanceof Error ? error.message : String(error)
			}`,
		);
		return noContent();
	}
};
