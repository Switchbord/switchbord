-- BORD-PERF: durable Real User Monitoring (RUM) for page load performance.
--
-- Motivation: operators reported a severe /inbox load regression (5-20s to
-- first thread, settings pages slow to respond). Vercel Speed Insights gives
-- aggregate percentiles but is not queryable per-route/per-metric over time,
-- so we cannot localize WHERE the time goes (server TTFB vs bundle download vs
-- hydration vs client data fetch) or watch a regression trend. This table is a
-- queryable, workspace-scoped, PII-FREE store of Web Vitals + custom timing
-- marks captured in the browser and beaconed to /api/telemetry/performance.
--
-- Design notes
-- ------------
-- * PII-free BY CONSTRUCTION: no message/contact/body/phone/email/name columns.
--   `route` is a NORMALIZED path template (e.g. "/inbox", "/settings/general"),
--   never a raw URL with query/fragment (the ingest endpoint strips those and
--   collapses dynamic segments). `metric` is a fixed vocabulary. Everything
--   else is a number or a coarse enum-like bucket.
-- * One row per captured metric sample (Web Vitals are reported once per page
--   lifecycle; custom marks fire per navigation). Kept narrow + append-only so
--   inserts are cheap and the table is trivially aggregatable.
-- * Workspace-scoped with RLS via app.has_workspace_access, matching every
--   other multi-tenant table. The ingest endpoint writes via the service-role
--   admin client (bypasses RLS); operators can read their own workspace's rows.
-- * Additive, idempotent, no destructive statements.

begin;

create table if not exists public.client_performance_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  -- Normalized route template, NOT a raw URL. e.g. "/inbox",
  -- "/settings/general", "/inbox/[conversation]". No query string / fragment.
  route text not null check (length(btrim(route)) > 0 and length(route) <= 256),
  -- Fixed metric vocabulary. Web Vitals (lowercased) + our custom inbox marks.
  --   Web Vitals:  ttfb | fcp | lcp | cls | inp | fid
  --   Custom:      shell_rendered | list_rendered | thread_shell_rendered |
  --                thread_hydrated | conversation_open | cache_paint |
  --                route_transition
  metric text not null check (length(btrim(metric)) > 0 and length(metric) <= 64),
  -- Metric value. For CLS this is the unitless layout-shift score (stored as-is,
  -- not ms); for every other metric it is milliseconds. `unit` disambiguates.
  value numeric(12, 3) not null check (value >= 0),
  unit text not null default 'ms' check (unit in ('ms', 'score', 'count')),
  -- web-vitals rating for the sample when applicable ('good' |
  -- 'needs-improvement' | 'poor'), else null for custom marks.
  rating text check (rating in ('good', 'needs-improvement', 'poor')),
  -- Coarse context for slicing without any PII. All optional / bucketed.
  nav_type text,          -- navigate | reload | back-forward | prerender
  device_kind text,       -- mobile | tablet | desktop (from a coarse UA hint)
  connection_type text,   -- effectiveType: 4g | 3g | 2g | slow-2g | unknown
  app_version text,       -- e.g. "0.18.88" so we can pin a regression to a release
  -- Correlates the metrics of a single page view (client-generated opaque id,
  -- NOT tied to any user/session identity). Lets us reconstruct one load's
  -- full waterfall (ttfb -> fcp -> lcp -> thread_hydrated) across rows.
  page_view_id uuid,
  created_at timestamptz not null default timezone('utc', now())
);

-- Primary query shape: "P75 of <metric> on <route> over the last N hours",
-- optionally sliced by app_version for regression pinning.
create index if not exists client_performance_events_ws_route_metric_idx
  on public.client_performance_events (workspace_id, route, metric, created_at desc);

-- Regression-by-release query: "did <metric> on <route> jump at <version>?"
create index if not exists client_performance_events_ws_version_idx
  on public.client_performance_events (workspace_id, app_version, metric, created_at desc);

-- Waterfall reconstruction for a single page view.
create index if not exists client_performance_events_page_view_idx
  on public.client_performance_events (page_view_id)
  where page_view_id is not null;

-- ── RLS ──────────────────────────────────────────────────────────────────────
-- Operators can read their own workspace's perf data (for an in-app dashboard);
-- the ingest endpoint writes via the service-role admin client (bypasses RLS).
alter table public.client_performance_events enable row level security;
drop policy if exists client_performance_events_workspace_access
  on public.client_performance_events;
create policy client_performance_events_workspace_access
  on public.client_performance_events
  for all
  using (app.has_workspace_access(workspace_id))
  with check (app.has_workspace_access(workspace_id));

comment on table public.client_performance_events is
  'BORD-PERF: PII-free Real User Monitoring. One row per Web Vitals sample or custom timing mark, captured in-browser and beaconed to /api/telemetry/performance. route is a normalized path template; value is ms except CLS (score). Query P75 by (workspace_id, route, metric) and pin regressions by app_version.';

commit;
