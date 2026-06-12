begin;

-- Restore the original insert contract for CTWA ad/post attribution rows.
-- The CAPI/status-only path started explicitly omitting enrichment_status for
-- normal ad/post referrals, which PostgREST sends as JSON null during upsert;
-- this caused NOT NULL failures and removed the orange Meta ad-context card.
-- Keep generic referral_conversion rows terminal/unavailable, but make ad/post
-- rows safe even when the client omits or nulls the field.
alter table public.conversation_attributions
  alter column enrichment_status set default 'pending';

create or replace function public.set_conversation_attributions_enrichment_status_default()
returns trigger
language plpgsql
as $$
begin
  if new.enrichment_status is null then
    if tg_op = 'UPDATE' then
      new.enrichment_status := coalesce(old.enrichment_status, 'pending');
    else
      new.enrichment_status := 'pending';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists conversation_attributions_enrichment_status_default
  on public.conversation_attributions;
create trigger conversation_attributions_enrichment_status_default
  before insert or update of enrichment_status
  on public.conversation_attributions
  for each row
  execute function public.set_conversation_attributions_enrichment_status_default();

comment on trigger conversation_attributions_enrichment_status_default
  on public.conversation_attributions is
  'Normalizes omitted/null enrichment_status to pending so CTWA ad/post attribution inserts cannot fail before operators see the Meta context card.';

commit;
