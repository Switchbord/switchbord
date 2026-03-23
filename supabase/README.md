# Supabase Baseline

This directory defines the initial database baseline for the internal WhatsApp operations platform.

## Migration order

1. `20260322120000_initial_schema.sql`
2. `20260322121000_rls.sql`
3. `20260322122000_realtime.sql`

## Notes

- The schema is workspace-scoped for multi-tenant safety.
- Webhooks are first-class records in `public.webhook_events`.
- Operational queue state lives in `public.outbox_jobs`.
- Supabase Realtime is enabled for conversation and operations tables in the final migration.
