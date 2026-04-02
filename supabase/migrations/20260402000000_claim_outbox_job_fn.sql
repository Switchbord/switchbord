-- Migration: claim_next_outbox_job RPC
--
-- Atomically claims the next pending outbox job using SELECT FOR UPDATE SKIP LOCKED
-- to prevent double-processing under concurrent workers.
--
-- Parameters:
--   p_workspace_id  - optional workspace filter; pass NULL to claim across all workspaces

create or replace function public.claim_next_outbox_job(
  p_workspace_id uuid default null
)
returns setof outbox_jobs
language plpgsql
security definer
as $$
declare
  v_now timestamptz := timezone('utc', now());
begin
  return query
    with candidate as (
      select id
      from outbox_jobs
      where status = 'pending'
        and scheduled_at <= v_now
        and (p_workspace_id is null or workspace_id = p_workspace_id)
      order by priority asc, scheduled_at asc
      limit 1
      for update skip locked
    )
    update outbox_jobs j
    set
      status       = 'running',
      started_at   = v_now,
      attempt_count = j.attempt_count + 1
    from candidate
    where j.id = candidate.id
    returning j.*;
end;
$$;

-- Grant execute to the service-role key used by the Supabase JS client
grant execute on function public.claim_next_outbox_job(uuid) to service_role;
