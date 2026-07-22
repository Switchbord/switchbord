-- Realtime-only outbox picker support index.
--
-- Non-transactional migration: CREATE INDEX CONCURRENTLY must run outside
-- BEGIN/COMMIT. Keep this migration standalone so writes to the hot outbox table
-- remain available while the partial index is built.

create index concurrently if not exists idx_outbox_jobs_realtime_due
  on public.outbox_jobs (priority, scheduled_at)
  where status in ('pending', 'rate_limited')
    and (
      (
        job_type = 'process_webhook_event'
        and payload->>'topic' in ('messages', 'user_preferences')
      )
      or (
        job_type = 'message.dispatch'
        and (
          (
            payload ? 'sendMode'
            and payload->>'sendMode' <> 'template'
          )
          or (
            payload->>'sendMode' = 'template'
            and not (
              payload ? 'campaignId'
              or payload ? 'campaignRecipientId'
              or payload ? 'batchKey'
              or lower(coalesce(payload->>'macroTag', '')) = 'campaign'
            )
          )
        )
      )
      or job_type = 'message.reaction.dispatch'
    );
