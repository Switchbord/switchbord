-- BORD-701 (epic BORD-699): persisted campaign safety preflight evidence.
--
-- Replaces the ad-hoc CSV/script-based campaign sanity checks (Switch5 era)
-- with durable, auditable DB evidence that the launch guard (BORD-700) can
-- enforce against and operators can review (BORD-707).
--
-- Two tables:
--   campaign_safety_audits          — one row per preflight run for a batchKey
--                                      or explicit campaign id set. Carries the
--                                      recipient_set_hash that the launch guard
--                                      compares against the live queued set, the
--                                      rolled-up severity counts, and the run
--                                      status/mode/config.
--   campaign_safety_audit_findings  — N rows per audit, one per (recipient,
--                                      finding_type) hit, with the evidence an
--                                      operator needs to action a withhold.
--
-- Design notes
-- ────────────
-- • recipient_set_hash: a deterministic hash of the sorted queued
--   campaign_recipient ids the audit covered. The launch guard recomputes it at
--   launch time; a mismatch means recipients changed after the audit, so the
--   audit is stale and launch must refuse (BORD-700 acceptance criteria).
-- • status: a run lifecycle, NOT a pass/fail verdict. pass/fail is derived from
--   hard_block_count (> 0 ⇒ not launchable). 'running' guards against reading a
--   half-written audit. 'failed' marks a preflight that errored mid-run.
-- • mode: 'audit_only' (default — produce findings, touch nothing) vs
--   'apply_withholds' (BORD-706 — also fail unsafe recipients). Stored so the
--   report (BORD-707) can distinguish what a run actually did.
-- • severity ladder: hard_block > medium_review > dnc > prior_outreach >
--   status_hit > pax_fuzzy > info. Only hard_block blocks launch by default;
--   the rest are surfaced for operator review / optional holds.
-- • All rows workspace-scoped with RLS via app.has_workspace_access, matching
--   every other multi-tenant table. The worker writes via the service-role
--   admin client which bypasses RLS.
-- • Idempotent / re-runnable: create-if-not-exists throughout; no destructive
--   statements.

begin;

-- ── campaign_safety_audits ───────────────────────────────────────────────────
create table if not exists public.campaign_safety_audits (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  -- Either a batchKey family (preferred) or an explicit campaign id set; at
  -- least one is always populated. batch_key matches campaigns.metadata->>'batchKey'.
  batch_key text,
  campaign_ids uuid[] not null default '{}'::uuid[],
  mode text not null default 'audit_only'
    check (mode in ('audit_only', 'apply_withholds')),
  status text not null default 'running'
    check (status in ('running', 'completed', 'failed')),
  -- Deterministic hash of the sorted queued campaign_recipient ids this audit
  -- covered. NULL while running; set on completion.
  recipient_set_hash text,
  recipient_count integer not null default 0,
  -- Rolled-up finding severity counts, kept on the audit row so the launch
  -- guard and report avoid an aggregate scan of the findings table.
  hard_block_count integer not null default 0,
  medium_review_count integer not null default 0,
  dnc_count integer not null default 0,
  prior_outreach_count integer not null default 0,
  status_hit_count integer not null default 0,
  pax_fuzzy_count integer not null default 0,
  -- Free-form run config (travel year/window, holdMediumPax, cutoffs) and a
  -- summary blob for the operator report. artifact_paths records any exported
  -- CSV/file evidence (local-only; never contains PII inline).
  config jsonb not null default '{}'::jsonb,
  summary jsonb not null default '{}'::jsonb,
  artifact_paths text[] not null default '{}'::text[],
  error_reason text,
  started_at timestamptz not null default timezone('utc', now()),
  finished_at timestamptz,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  constraint campaign_safety_audits_batch_or_campaigns
    check (batch_key is not null or array_length(campaign_ids, 1) is not null)
);

-- Launch guard reads "latest completed audit for this batch_key/workspace".
create index if not exists campaign_safety_audits_workspace_batch_idx
  on public.campaign_safety_audits (workspace_id, batch_key, started_at desc);

-- Launch guard also resolves by campaign id (GIN over the id array).
create index if not exists campaign_safety_audits_workspace_campaigns_idx
  on public.campaign_safety_audits using gin (campaign_ids)
  where array_length(campaign_ids, 1) is not null;

-- ── campaign_safety_audit_findings ───────────────────────────────────────────
create table if not exists public.campaign_safety_audit_findings (
  id uuid primary key default gen_random_uuid(),
  audit_id uuid not null
    references public.campaign_safety_audits(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  severity text not null
    check (severity in (
      'hard_block', 'medium_review', 'dnc',
      'prior_outreach', 'status_hit', 'pax_fuzzy', 'info'
    )),
  -- e.g. 'travel_status_1_3', 'pax_fuzzy_spouse', 'dnc_opted_out',
  -- 'negative_reply', 'prior_outreach', 'no_response_retouch'. Free text so new
  -- gates (BORD-703/704/705) can add types without a migration.
  finding_type text not null check (length(btrim(finding_type)) > 0),
  campaign_recipient_id uuid,
  contact_id uuid,
  -- Identity-expansion evidence: which Travio id matched and how (direct /
  -- contact_point / contacts_json / neo4j_resolves_to / neo4j_possible_same_as).
  matched_travio_id text,
  match_methods text[] not null default '{}'::text[],
  -- Reservation / pax / message evidence and a confidence band for fuzzy gates.
  evidence jsonb not null default '{}'::jsonb,
  confidence text check (confidence in ('high', 'medium', 'low')),
  created_at timestamptz not null default timezone('utc', now())
);

-- Operator review + launch guard both filter findings by audit + severity.
create index if not exists campaign_safety_audit_findings_audit_severity_idx
  on public.campaign_safety_audit_findings (audit_id, severity);

-- Queryable by recipient/contact for the report (BORD-707) and apply-withholds
-- (BORD-706).
create index if not exists campaign_safety_audit_findings_recipient_idx
  on public.campaign_safety_audit_findings (workspace_id, campaign_recipient_id)
  where campaign_recipient_id is not null;

create index if not exists campaign_safety_audit_findings_contact_idx
  on public.campaign_safety_audit_findings (workspace_id, contact_id)
  where contact_id is not null;

-- ── RLS ──────────────────────────────────────────────────────────────────────
alter table public.campaign_safety_audits enable row level security;
drop policy if exists campaign_safety_audits_workspace_access
  on public.campaign_safety_audits;
create policy campaign_safety_audits_workspace_access
  on public.campaign_safety_audits
  for all
  using (app.has_workspace_access(workspace_id))
  with check (app.has_workspace_access(workspace_id));

alter table public.campaign_safety_audit_findings enable row level security;
drop policy if exists campaign_safety_audit_findings_workspace_access
  on public.campaign_safety_audit_findings;
create policy campaign_safety_audit_findings_workspace_access
  on public.campaign_safety_audit_findings
  for all
  using (app.has_workspace_access(workspace_id))
  with check (app.has_workspace_access(workspace_id));

comment on table public.campaign_safety_audits is
  'BORD-701: persisted campaign safety preflight runs. Latest completed row per batch_key/campaign set drives the BORD-700 launch guard; pass = hard_block_count = 0 and recipient_set_hash matches the live queued set.';
comment on table public.campaign_safety_audit_findings is
  'BORD-701: per-recipient safety findings for a campaign_safety_audits run. Severity hard_block blocks launch; other severities are surfaced for operator review / optional holds.';

commit;
