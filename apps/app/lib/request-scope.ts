/**
 * Server request scope helpers (BORD-1097 I1, BORD-1088 T2).
 *
 * - Per-request memo for the lookups the /inbox page and AppShell both need
 *   (auth, operator access, settings overview, profile, memberships), so one
 *   request loads each of them once.
 * - Server-Timing for inbox route handlers and one log line for the /inbox
 *   page loader: total ms, Supabase calls, longest sequential Supabase chain.
 *
 * Memo scoping:
 * - Route handlers: `withInboxServerTiming` enters a request scope
 *   (AsyncLocalStorage) whose memo lives for that request.
 * - Server Components: React `cache()` is per request during a render, so the
 *   page and AppShell share `getRenderMemo()`. The page loader also puts that
 *   same map on its request scope. Outside a render `cache()` is a
 *   passthrough, so nothing is shared across requests.
 *
 * INBOX_SERVER_TIMING (default on): unset/"1" adds the Server-Timing header to
 * inbox API responses and logs one line per /inbox page load; "log" also logs
 * one line per API request; "0"/"off" disables both. Values are counts and
 * durations only (no ids, no PII). The request scope and memo stay active when
 * the flag is off; only the output is switched off.
 */
import { auth } from "@repo/auth/server";
import {
	getSettingsOverview,
	getUserSettingsProfile,
	getUserWorkspaces,
} from "@repo/database";
import { createTtlReadCache } from "@repo/database/read-cache";
import {
	createRequestScope,
	getRequestScope,
	memoizeInRequest,
	type RequestScopeSnapshot,
	runInExistingOrNewRequestScope,
	snapshotRequestScope,
	timeInRequest,
} from "@repo/database/request-scope";
import { cache } from "react";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const getRenderMemo = cache((): Map<string, Promise<unknown>> => new Map());

const resolveMemo = (): Map<string, Promise<unknown>> =>
	getRequestScope()?.memo ?? getRenderMemo();

const memo = <T>(key: string, load: () => Promise<T>): Promise<T> =>
	memoizeInRequest(key, load, resolveMemo());

export const getRequestAuth = () =>
	memo("auth", () => timeInRequest("auth", () => auth()));

export const getRequestOperatorAccess = (input: {
	readonly userId: string;
	readonly email?: string | null;
	readonly emailConfirmed?: boolean;
	readonly request?: Request;
}) =>
	memo(
		`access:${input.userId}:${input.email ?? ""}:${input.emailConfirmed ? 1 : 0}`,
		() =>
			timeInRequest("access", () =>
				resolveOperatorWorkspaceAccessForRequest(input),
			),
	);

type SettingsOverviewResult = Awaited<ReturnType<typeof getSettingsOverview>>;

// INBOX_SETTINGS_CACHE_TTL_MS: in-process TTL (ms, max 30000) for the settings
// overview. Unset/0 = off (current behaviour). Settings writes live outside
// the inbox, so there is no invalidation hook: an edit shows within one TTL.
const settingsOverviewCache = createTtlReadCache<SettingsOverviewResult>({
	ttlEnvVar: "INBOX_SETTINGS_CACHE_TTL_MS",
	maxEntries: 500,
	// An overview built after the onboarding-method read failed carries a
	// fallback "manual" checklist: never keep it, or /inbox could route on it
	// for a whole TTL while /settings/getting-started reads the real value.
	shouldCache: (overview) => overview.onboarding.methodLookupFailed !== true,
});

export const getRequestSettingsOverview = (workspaceId: string) =>
	memo(`settings:${workspaceId}`, () =>
		settingsOverviewCache.get(workspaceId, () =>
			getSettingsOverview(workspaceId),
		),
	);

export const getRequestUserWorkspaces = (userId: string) =>
	memo(`workspaces:${userId}`, () => getUserWorkspaces(userId));

export const getRequestUserSettingsProfile = (input: {
	readonly workspaceId: string;
	readonly userId: string;
	readonly email?: string | null;
}) =>
	memo(
		`profile:${input.workspaceId}:${input.userId}:${input.email ?? ""}`,
		() => getUserSettingsProfile({ ...input }),
	);

/**
 * Starts the AppShell lookups early so they overlap the page's own loads.
 * AppShell awaits the same memoised promises later in the render.
 */
export const preloadAppShellData = (input: {
	readonly workspaceId: string;
	readonly userId: string;
	readonly email?: string | null;
}): void => {
	void getRequestUserSettingsProfile(input).catch(() => undefined);
	void getRequestUserWorkspaces(input.userId).catch(() => undefined);
};

export type InboxServerTimingMode = "off" | "header" | "log";

export const resolveInboxServerTimingMode = (
	raw: string | undefined = process.env.INBOX_SERVER_TIMING,
): InboxServerTimingMode => {
	const value = raw?.trim().toLowerCase();
	if (!value) return "header";
	if (value === "0" || value === "off" || value === "false" || value === "no")
		return "off";
	if (value === "log") return "log";
	return "header";
};

const roundMs = (value: number) => Math.round(value * 10) / 10;

const SERVER_TIMING_NAME = /[^a-zA-Z0-9_-]/g;

/**
 * `total;dur=<ms>, sb-calls;dur=<n>, sb-waves;dur=<n>, sb-busy;dur=<ms>` plus
 * named timings (auth, access). Counts ride in `dur` so they stay numeric for
 * PerformanceServerTiming consumers. Entries already present in `existing`
 * (e.g. a route's own `total`) are kept and not duplicated.
 */
export const formatInboxServerTiming = (
	snapshot: RequestScopeSnapshot,
	existing?: string | null,
): string => {
	const existingNames = new Set(
		(existing ?? "")
			.split(",")
			.map((entry) => entry.split(";")[0]?.trim())
			.filter((name): name is string => Boolean(name)),
	);
	const entries: Array<[string, number, string?]> = [
		["total", roundMs(snapshot.totalMs)],
		["sb-calls", snapshot.supabaseCalls, "supabase calls"],
		["sb-waves", snapshot.supabaseWaves, "longest sequential supabase chain"],
		["sb-busy", roundMs(snapshot.supabaseBusyMs)],
		...Object.entries(snapshot.timings).map(([name, ms]): [string, number] => [
			name,
			roundMs(ms),
		]),
	];
	const formatted = entries
		.map(
			([name, value, desc]) =>
				[name.replace(SERVER_TIMING_NAME, "_"), value, desc] as const,
		)
		.filter(
			([name, value]) => !existingNames.has(name) && Number.isFinite(value),
		)
		.map(([name, value, desc]) =>
			desc ? `${name};dur=${value};desc="${desc}"` : `${name};dur=${value}`,
		);
	return [existing?.trim(), ...formatted].filter(Boolean).join(", ");
};

const logInboxServerTiming = (snapshot: RequestScopeSnapshot) => {
	console.info(
		"[inbox-server-timing]",
		JSON.stringify({
			route: snapshot.label,
			total_ms: roundMs(snapshot.totalMs),
			supabase_calls: snapshot.supabaseCalls,
			supabase_waves: snapshot.supabaseWaves,
			supabase_busy_ms: roundMs(snapshot.supabaseBusyMs),
			...Object.fromEntries(
				Object.entries(snapshot.timings).map(([name, ms]) => [
					`${name}_ms`,
					roundMs(ms),
				]),
			),
		}),
	);
};

/**
 * Wraps an inbox route handler: one request scope per request (memo +
 * counters) and a Server-Timing header on every response the handler returns.
 */
export const withInboxServerTiming =
	<Args extends unknown[], R extends Response>(
		label: string,
		handler: (...args: Args) => Promise<R>,
	) =>
	(...args: Args): Promise<R> =>
		runInExistingOrNewRequestScope(
			() => createRequestScope(label),
			async (scope) => {
				const response = await handler(...args);
				const mode = resolveInboxServerTimingMode();
				if (mode === "off") return response;
				const snapshot = snapshotRequestScope(scope);
				try {
					response.headers.set(
						"Server-Timing",
						formatInboxServerTiming(
							snapshot,
							response.headers.get("Server-Timing"),
						),
					);
				} catch {
					// Immutable headers (should not happen for NextResponse): skip.
				}
				if (mode === "log") logInboxServerTiming(snapshot);
				return response;
			},
		);

/**
 * Runs the /inbox page loader in a request scope that shares the render memo
 * with AppShell, and logs one timing line when it settles (including
 * redirects). A page cannot set response headers, and the shell has already
 * streamed by the time the loader finishes, so the page gets a log line
 * instead of a header.
 */
export const runInboxPageLoader = <T>(
	label: string,
	load: () => Promise<T>,
): Promise<T> =>
	runInExistingOrNewRequestScope(
		() => createRequestScope(label, getRenderMemo()),
		async (scope) => {
			try {
				return await load();
			} finally {
				if (resolveInboxServerTimingMode() !== "off") {
					logInboxServerTiming(snapshotRequestScope(scope));
				}
			}
		},
	);
