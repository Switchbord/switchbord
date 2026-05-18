# BORD-713 — Live Supabase Discovery Baseline

Captured at: 2026-05-18T19:21:34.381778Z

Worktree: `/root/sb2-bord713-db-discovery`

Source env file: `/root/switchbord/apps/api/.env.prod.real`

DB URL: `postgresql://postgres.jazlpcbhkjtsbxeevesq:***@aws-1-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require`

Mutation posture: **read-only**. All commands executed were `SELECT` catalog/statistics queries via `psql -c`. No schema/data mutation queries were run.

## Executive summary

- Public base tables discovered live: **70**
- Public indexes discovered live: **288**
- Public tables with RLS enabled: **70**
- Public tables with RLS disabled: **0**
- Public RLS policies discovered: **109**
- Public triggers discovered: **28**
- Public functions/RPCs discovered: **62**
- Public enum types discovered: **15**
- Secret-shaped non-hash/non-id columns discovered: **23**

Raw TSV snapshots are in `planning/db-hardening/artifacts/*.tsv`; machine-readable bundle is `planning/db-hardening/artifacts/2026-05-16-live-discovery.json`.

### Live-vs-dump drift note

The corrected `/root/swbdb.sql` dump had 69 public tables, while live Supabase currently has 70. The extra live table is `campaign_recipient_client_contexts`, which was created/applied after the dump. This is expected drift and is relevant to later discovery/migration-history work.

### Policy-count correction

The first version of this baseline overstated the RLS policy count as 241 because multiline `pg_policies.qual` expressions made the raw TSV line count look like policy rows. A JSON-safe re-query during BORD-714 confirmed the correct live count is **109 public RLS policies** across **64 tables**. The detailed policy audit lives in `2026-05-18-rls-audit.md`.

## Live table inventory

| table | live rows est | dead rows est | total size | RLS | policies | indexes | triggers |
|---|---:|---:|---:|---|---:|---:|---:|
| `audit_logs` | 228693 | 0 | 119 MB | t | 3 | 7 | 0 |
| `message_events` | 129640 | 4222 | 99 MB | t | 1 | 3 | 0 |
| `contact_tag_links` | 112973 | 0 | 17 MB | t | 1 | 2 | 0 |
| `outbox_jobs` | 109421 | 8139 | 89 MB | t | 1 | 6 | 3 |
| `webhook_events` | 81084 | 1117 | 638 MB | t | 1 | 7 | 0 |
| `messages` | 41033 | 4414 | 99 MB | t | 1 | 11 | 3 |
| `contacts` | 28199 | 3963 | 24 MB | t | 1 | 10 | 1 |
| `campaign_recipients` | 19464 | 2919 | 31 MB | t | 1 | 5 | 1 |
| `conversation_label_links` | 17234 | 20 | 3088 kB | t | 3 | 3 | 0 |
| `conversations` | 13237 | 1342 | 8200 kB | t | 1 | 13 | 1 |
| `messaging_events` | 12689 | 0 | 6584 kB | t | 3 | 10 | 0 |
| `conversation_assignees` | 3714 | 65 | 1272 kB | t | 1 | 3 | 0 |
| `consent_events` | 931 | 0 | 584 kB | t | 2 | 3 | 1 |
| `contact_notes` | 300 | 0 | 512 kB | t | 2 | 3 | 0 |
| `tags` | 270 | 11 | 144 kB | t | 1 | 2 | 0 |
| `conversation_attributions` | 251 | 70 | 984 kB | t | 1 | 4 | 0 |
| `conversation_review_requests` | 195 | 0 | 120 kB | t | 1 | 4 | 1 |
| `campaigns` | 143 | 49 | 872 kB | t | 1 | 3 | 1 |
| `templates` | 96 | 14 | 240 kB | t | 1 | 4 | 1 |
| `conversation_labels` | 83 | 2 | 96 kB | t | 4 | 3 | 0 |
| `app_releases` | 64 | 1 | 64 kB | t | 1 | 3 | 0 |
| `onboarding_events` | 58 | 0 | 96 kB | t | 1 | 3 | 0 |
| `journey_runs` | 41 | 34 | 128 kB | t | 2 | 3 | 0 |
| `asset_files` | 26 | 18 | 112 kB | t | 3 | 3 | 0 |
| `whatsapp_flow_events` | 18 | 0 | 176 kB | t | 1 | 7 | 0 |
| `workspace_invites` | 18 | 41 | 80 kB | t | 2 | 4 | 1 |
| `workspace_members` | 18 | 1 | 48 kB | t | 2 | 2 | 0 |
| `journey_run_waits` | 16 | 17 | 64 kB | t | 2 | 3 | 0 |
| `webhook_domain_events` | 11 | 0 | 80 kB | t | 1 | 4 | 0 |
| `api_keys` | 10 | 9 | 80 kB | t | 2 | 4 | 0 |
| `llm_model_pricing` | 10 | 10 | 80 kB | t | 2 | 4 | 0 |
| `llm_usage_events` | 8 | 0 | 176 kB | t | 2 | 10 | 0 |
| `channels` | 7 | 13 | 144 kB | t | 1 | 6 | 1 |
| `conversation_notes` | 7 | 0 | 48 kB | t | 4 | 2 | 1 |
| `whatsapp_provider_accounts` | 7 | 5 | 80 kB | t | 1 | 4 | 1 |
| `ai_thread_messages` | 6 | 0 | 32 kB | t | 1 | 1 | 0 |
| `workspace_knowledge_entries` | 6 | 0 | 88 kB | t | 2 | 4 | 0 |
| `workspaces` | 6 | 8 | 80 kB | t | 2 | 2 | 1 |
| `ai_agents` | 4 | 1 | 48 kB | t | 2 | 2 | 1 |
| `journey_versions` | 3 | 0 | 64 kB | t | 2 | 3 | 0 |
| `journeys` | 3 | 3 | 48 kB | t | 1 | 2 | 1 |
| `ai_threads` | 2 | 6 | 32 kB | t | 1 | 1 | 0 |
| `llm_provider_configs` | 2 | 0 | 48 kB | t | 2 | 2 | 0 |
| `phone_number_routing` | 2 | 15 | 64 kB | t | 1 | 3 | 0 |
| `whatsapp_flows` | 1 | 1 | 96 kB | t | 1 | 5 | 1 |
| `account_alerts` | 0 | 0 | 64 kB | t | 1 | 6 | 1 |
| `agent_ab_tests` | 0 | 0 | 24 kB | t | 1 | 2 | 1 |
| `agent_evaluations` | 0 | 0 | 24 kB | t | 2 | 2 | 0 |
| `ai_agent_executions` | 0 | 0 | 32 kB | t | 1 | 3 | 1 |
| `analytics_daily_agent_usage` | 0 | 0 | 24 kB | t | 0 | 3 | 0 |
| `analytics_daily_message_volume` | 0 | 0 | 24 kB | t | 0 | 3 | 0 |
| `analytics_daily_token_spend` | 0 | 0 | 32 kB | t | 0 | 3 | 0 |
| `assignment_rules` | 0 | 0 | 32 kB | t | 0 | 3 | 0 |
| `broadcast_outbox` | 0 | 0 | 24 kB | t | 0 | 2 | 0 |
| `campaign_mm_metrics` | 0 | 0 | 16 kB | t | 1 | 2 | 0 |
| `campaign_recipient_client_contexts` | 0 | 0 | 48 kB | t | 0 | 5 | 1 |
| `contact_field_definitions` | 0 | 0 | 32 kB | t | 4 | 3 | 0 |
| `contact_import_jobs` | 0 | 0 | 32 kB | t | 3 | 3 | 0 |
| `contact_merge_suggestions` | 0 | 0 | 24 kB | t | 1 | 2 | 0 |
| `inbound_webhook_configs` | 0 | 0 | 48 kB | t | 2 | 5 | 1 |
| `inbound_webhook_runs` | 0 | 0 | 40 kB | t | 2 | 4 | 0 |
| `message_click_events` | 0 | 0 | 32 kB | t | 1 | 3 | 0 |
| `message_drafts` | 0 | 0 | 48 kB | t | 2 | 5 | 1 |
| `responder_runs` | 0 | 0 | 112 kB | t | 2 | 11 | 1 |
| `saved_replies` | 0 | 0 | 32 kB | t | 4 | 3 | 0 |
| `sla_policies` | 0 | 0 | 32 kB | t | 4 | 3 | 0 |
| `usage_stats` | 0 | 0 | 32 kB | t | 2 | 3 | 0 |
| `website_widget_channels` | 0 | 0 | 48 kB | t | 1 | 5 | 0 |
| `website_widget_sessions` | 0 | 0 | 40 kB | t | 1 | 4 | 0 |
| `website_widget_visitors` | 0 | 0 | 64 kB | t | 1 | 7 | 0 |

## RLS enablement

No public base tables with RLS disabled were found.

Tables with RLS enabled live:

- `account_alerts` (force=f)
- `agent_ab_tests` (force=f)
- `agent_evaluations` (force=f)
- `ai_agent_executions` (force=f)
- `ai_agents` (force=f)
- `ai_thread_messages` (force=f)
- `ai_threads` (force=f)
- `analytics_daily_agent_usage` (force=f)
- `analytics_daily_message_volume` (force=f)
- `analytics_daily_token_spend` (force=f)
- `api_keys` (force=f)
- `app_releases` (force=f)
- `asset_files` (force=f)
- `assignment_rules` (force=f)
- `audit_logs` (force=f)
- `broadcast_outbox` (force=f)
- `campaign_mm_metrics` (force=f)
- `campaign_recipient_client_contexts` (force=f)
- `campaign_recipients` (force=f)
- `campaigns` (force=f)
- `channels` (force=f)
- `consent_events` (force=f)
- `contact_field_definitions` (force=f)
- `contact_import_jobs` (force=f)
- `contact_merge_suggestions` (force=f)
- `contact_notes` (force=f)
- `contact_tag_links` (force=f)
- `contacts` (force=f)
- `conversation_assignees` (force=f)
- `conversation_attributions` (force=f)
- `conversation_label_links` (force=f)
- `conversation_labels` (force=f)
- `conversation_notes` (force=f)
- `conversation_review_requests` (force=f)
- `conversations` (force=f)
- `inbound_webhook_configs` (force=f)
- `inbound_webhook_runs` (force=f)
- `journey_run_waits` (force=f)
- `journey_runs` (force=f)
- `journey_versions` (force=f)
- `journeys` (force=f)
- `llm_model_pricing` (force=f)
- `llm_provider_configs` (force=f)
- `llm_usage_events` (force=f)
- `message_click_events` (force=f)
- `message_drafts` (force=f)
- `message_events` (force=f)
- `messages` (force=f)
- `messaging_events` (force=f)
- `onboarding_events` (force=f)
- `outbox_jobs` (force=f)
- `phone_number_routing` (force=f)
- `responder_runs` (force=f)
- `saved_replies` (force=f)
- `sla_policies` (force=f)
- `tags` (force=f)
- `templates` (force=f)
- `usage_stats` (force=f)
- `webhook_domain_events` (force=f)
- `webhook_events` (force=f)
- `website_widget_channels` (force=f)
- `website_widget_sessions` (force=f)
- `website_widget_visitors` (force=f)
- `whatsapp_flow_events` (force=f)
- `whatsapp_flows` (force=f)
- `whatsapp_provider_accounts` (force=f)
- `workspace_invites` (force=f)
- `workspace_knowledge_entries` (force=f)
- `workspace_members` (force=f)
- `workspaces` (force=f)

## RLS policies

| table | policy | cmd | roles | qual | with_check |
|---|---|---|---|---|---|
| `account_alerts` | `account_alerts workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `agent_ab_tests` | `Workspace members can manage ab tests` | ALL | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `agent_evaluations` | `Workspace members can insert evaluations` | INSERT | `{public}` | `` | `(workspace_id IN ( SELECT workspace_members.workspace_id` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `agent_evaluations` | `Workspace members can read evaluations` | SELECT | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `ai_agent_executions` | `workspace members can view agent executions` | SELECT | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `ai_agents` | `workspace members can view agents` | SELECT | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `ai_agents` | `workspace owners can manage agents` | ALL | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `ai_thread_messages` | `users can manage messages in their threads` | ALL | `{public}` | `(thread_id IN ( SELECT ai_threads.id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `ai_threads` | `users can manage their own threads` | ALL | `{public}` | `(user_id = auth.uid())` | `` |
| `api_keys` | `api key management` | ALL | `{authenticated}` | `app.has_workspace_role(workspace_id, ARRAY['owner'::member_role, 'admin'::member_role])` | `app.has_workspace_role(workspace_id, ARRAY['owner'::member_role, 'admin'::member_role])` |
| `api_keys` | `api key read access` | SELECT | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `` |
| `app_releases` | `app_releases readable by authenticated users` | SELECT | `{authenticated}` | `true` | `` |
| `asset_files` | `workspace admins can delete assets` | DELETE | `{public}` | `app.has_workspace_access(workspace_id)` | `` |
| `asset_files` | `workspace members can insert assets` | INSERT | `{public}` | `` | `app.has_workspace_access(workspace_id)` |
| `asset_files` | `workspace members can read assets` | SELECT | `{public}` | `app.has_workspace_access(workspace_id)` | `` |
| `audit_logs` | `Service role can insert audit logs` | INSERT | `{public}` | `` | `true` |
| `audit_logs` | `Service role can manage audit logs` | ALL | `{public}` | `true` | `true` |
| `audit_logs` | `Workspace members can read audit logs` | SELECT | `{public}` | `(workspace_id IN ( SELECT wm.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `campaign_mm_metrics` | `service role full access` | ALL | `{service_role}` | `true` | `true` |
| `campaign_recipients` | `campaign_recipients workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `campaigns` | `campaigns workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `channels` | `channels workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `consent_events` | `Service role can manage consent events` | ALL | `{public}` | `true` | `true` |
| `consent_events` | `Workspace member can select consent events` | SELECT | `{public}` | `(workspace_id IN ( SELECT wm.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `contact_field_definitions` | `Workspace members can delete contact field definitions` | DELETE | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `contact_field_definitions` | `Workspace members can insert contact field definitions` | INSERT | `{public}` | `` | `(workspace_id IN ( SELECT workspace_members.workspace_id` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `contact_field_definitions` | `Workspace members can read contact field definitions` | SELECT | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `contact_field_definitions` | `Workspace members can update contact field definitions` | UPDATE | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `contact_import_jobs` | `Workspace members can insert contact import jobs` | INSERT | `{public}` | `` | `(workspace_id IN ( SELECT workspace_members.workspace_id` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `contact_import_jobs` | `Workspace members can read contact import jobs` | SELECT | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `contact_import_jobs` | `Workspace members can update contact import jobs` | UPDATE | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `contact_merge_suggestions` | `contact_merge_suggestions_workspace_access` | ALL | `{public}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `contact_notes` | `contact_notes_insert` | INSERT | `{public}` | `` | `(EXISTS ( SELECT 1` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `contact_notes` | `contact_notes_select` | SELECT | `{public}` | `(EXISTS ( SELECT 1` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `contact_tag_links` | `contact_tag_links workspace access` | ALL | `{authenticated}` | `(EXISTS ( SELECT 1` | `` |
| `` | `` |  | `` | `` | `` |
| `(EXISTS ( SELECT 1` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `contacts` | `contacts workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `conversation_assignees` | `conversation assignees workspace access` | ALL | `{public}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `conversation_attributions` | `conversation_attributions_workspace_access` | ALL | `{public}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `conversation_label_links` | `Workspace members can delete conversation label links` | DELETE | `{public}` | `(conversation_id IN ( SELECT c.id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `conversation_label_links` | `Workspace members can insert conversation label links` | INSERT | `{public}` | `` | `((conversation_id IN ( SELECT c.id` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `conversation_label_links` | `Workspace members can read conversation label links` | SELECT | `{public}` | `(conversation_id IN ( SELECT c.id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `conversation_labels` | `Workspace members can delete conversation labels` | DELETE | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `conversation_labels` | `Workspace members can insert conversation labels` | INSERT | `{public}` | `` | `(workspace_id IN ( SELECT workspace_members.workspace_id` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `conversation_labels` | `Workspace members can read conversation labels` | SELECT | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `conversation_labels` | `Workspace members can update conversation labels` | UPDATE | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `conversation_notes` | `Note authors can delete their own notes` | DELETE | `{public}` | `(author_id = auth.uid())` | `` |
| `conversation_notes` | `Note authors can update their own notes` | UPDATE | `{public}` | `((author_id = auth.uid()) AND (deleted_at IS NULL))` | `(author_id = auth.uid())` |
| `conversation_notes` | `Workspace members can insert conversation notes` | INSERT | `{public}` | `` | `(workspace_id IN ( SELECT workspace_members.workspace_id` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `conversation_notes` | `Workspace members can read conversation notes` | SELECT | `{public}` | `((workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `conversation_review_requests` | `conversation review requests workspace read` | SELECT | `{public}` | `app.has_workspace_access(workspace_id)` | `` |
| `conversations` | `conversations workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `inbound_webhook_configs` | `inbound webhook config management` | ALL | `{authenticated}` | `app.has_workspace_role(workspace_id, ARRAY['owner'::member_role, 'admin'::member_role])` | `app.has_workspace_role(workspace_id, ARRAY['owner'::member_role, 'admin'::member_role])` |
| `inbound_webhook_configs` | `inbound webhook config read access` | SELECT | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `` |
| `inbound_webhook_runs` | `inbound webhook run management` | ALL | `{authenticated}` | `app.has_workspace_role(workspace_id, ARRAY['owner'::member_role, 'admin'::member_role])` | `app.has_workspace_role(workspace_id, ARRAY['owner'::member_role, 'admin'::member_role])` |
| `inbound_webhook_runs` | `inbound webhook run read access` | SELECT | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `` |
| `journey_run_waits` | `journey_run_waits_workspace_insert` | INSERT | `{authenticated}` | `` | `app.has_workspace_access(workspace_id)` |
| `journey_run_waits` | `journey_run_waits_workspace_select` | SELECT | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `` |
| `journey_runs` | `journey_runs_workspace_insert` | INSERT | `{public}` | `` | `(workspace_id IN ( SELECT workspace_members.workspace_id` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `journey_runs` | `journey_runs_workspace_select` | SELECT | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `journey_versions` | `journey_versions_workspace_insert` | INSERT | `{public}` | `` | `(EXISTS ( SELECT 1` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `journey_versions` | `journey_versions_workspace_select` | SELECT | `{public}` | `(EXISTS ( SELECT 1` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `journeys` | `journeys workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `llm_model_pricing` | `Service role can insert model pricing` | INSERT | `{service_role}` | `` | `true` |
| `llm_model_pricing` | `Workspace members can read model pricing` | SELECT | `{authenticated}` | `true` | `` |
| `llm_provider_configs` | `workspace members can view llm configs` | SELECT | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `llm_provider_configs` | `workspace owners can manage llm configs` | ALL | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `llm_usage_events` | `Service role can insert usage events` | INSERT | `{service_role}` | `` | `true` |
| `llm_usage_events` | `Workspace members can read their own usage events` | SELECT | `{authenticated}` | `(workspace_id IN ( SELECT ws.id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `message_click_events` | `workspace_isolation` | ALL | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `message_drafts` | `workspace members can manage message drafts` | ALL | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `message_drafts` | `workspace members can view message drafts` | SELECT | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `message_events` | `message_events workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `messages` | `messages workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `messaging_events` | `Service role can insert messaging events` | INSERT | `{service_role}` | `` | `true` |
| `messaging_events` | `Service role can update messaging events` | UPDATE | `{service_role}` | `true` | `true` |
| `messaging_events` | `Workspace members can read messaging events` | SELECT | `{authenticated}` | `(workspace_id IN ( SELECT ws.id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `onboarding_events` | `onboarding_events workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `outbox_jobs` | `outbox_jobs workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `phone_number_routing` | `workspace members can read routing` | SELECT | `{public}` | `app.has_workspace_access(workspace_id)` | `` |
| `responder_runs` | `service role can insert responder runs` | INSERT | `{service_role}` | `` | `true` |
| `responder_runs` | `service role can update responder runs` | UPDATE | `{service_role}` | `true` | `true` |
| `saved_replies` | `Workspace members can delete saved replies` | DELETE | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `saved_replies` | `Workspace members can insert saved replies` | INSERT | `{public}` | `` | `(workspace_id IN ( SELECT workspace_members.workspace_id` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `saved_replies` | `Workspace members can read saved replies` | SELECT | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `saved_replies` | `Workspace members can update saved replies` | UPDATE | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `sla_policies` | `Workspace members can delete SLA policies` | DELETE | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `sla_policies` | `Workspace members can insert SLA policies` | INSERT | `{public}` | `` | `(workspace_id IN ( SELECT workspace_members.workspace_id` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `sla_policies` | `Workspace members can read SLA policies` | SELECT | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `sla_policies` | `Workspace members can update SLA policies` | UPDATE | `{public}` | `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `(workspace_id IN ( SELECT workspace_members.workspace_id` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `tags` | `tags workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `templates` | `templates workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `usage_stats` | `Service role can manage usage stats` | ALL | `{public}` | `true` | `true` |
| `usage_stats` | `Workspace members can read usage stats` | SELECT | `{public}` | `(workspace_id IN ( SELECT wm.workspace_id` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `webhook_domain_events` | `webhook_domain_events workspace access` | SELECT | `{public}` | `(EXISTS ( SELECT 1` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `webhook_events` | `webhook_events workspace access` | ALL | `{authenticated}` | `((workspace_id IS NOT NULL) AND app.has_workspace_access(workspace_id))` | `((workspace_id IS NOT NULL) AND app.has_workspace_access(workspace_id))` |
| `website_widget_channels` | `website widget channels workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `website_widget_sessions` | `workspace members can manage website widget sessions` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `website_widget_visitors` | `workspace members can manage website widget visitors` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `whatsapp_flow_events` | `whatsapp_flow_events workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `whatsapp_flows` | `whatsapp_flows workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `whatsapp_provider_accounts` | `whatsapp_provider_accounts workspace access` | ALL | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `app.has_workspace_access(workspace_id)` |
| `workspace_invites` | `workspace invite access` | SELECT | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `` |
| `workspace_invites` | `workspace invite management` | ALL | `{authenticated}` | `app.has_workspace_role(workspace_id, ARRAY['owner'::member_role, 'admin'::member_role])` | `app.has_workspace_role(workspace_id, ARRAY['owner'::member_role, 'admin'::member_role])` |
| `workspace_knowledge_entries` | `workspace_knowledge_entries_select` | SELECT | `{public}` | `(EXISTS ( SELECT 1` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `workspace_knowledge_entries` | `workspace_knowledge_entries_write` | ALL | `{public}` | `(EXISTS ( SELECT 1` | `` |
| `` | `` |  | `` | `` | `` |
| `(EXISTS ( SELECT 1` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `` | `` |  | `` | `` | `` |
| `workspace_members` | `workspace members can read workspace_members` | SELECT | `{authenticated}` | `app.has_workspace_access(workspace_id)` | `` |
| `workspace_members` | `workspace owners and admins can manage workspace_members` | ALL | `{authenticated}` | `app.has_workspace_role(workspace_id, ARRAY['owner'::member_role, 'admin'::member_role])` | `app.has_workspace_role(workspace_id, ARRAY['owner'::member_role, 'admin'::member_role])` |
| `workspaces` | `workspace members can read workspaces` | SELECT | `{authenticated}` | `app.has_workspace_access(id)` | `` |
| `workspaces` | `workspace owners and admins can update workspaces` | UPDATE | `{authenticated}` | `app.has_workspace_role(id, ARRAY['owner'::member_role, 'admin'::member_role])` | `app.has_workspace_role(id, ARRAY['owner'::member_role, 'admin'::member_role])` |

## Index inventory by hot table

### `outbox_jobs`

- `idx_outbox_jobs_channel_id` — `CREATE INDEX idx_outbox_jobs_channel_id ON public.outbox_jobs USING btree (channel_id) WHERE (channel_id IS NOT NULL)`
- `idx_outbox_jobs_retry_after` — `CREATE INDEX idx_outbox_jobs_retry_after ON public.outbox_jobs USING btree (retry_after) WHERE (retry_after IS NOT NULL)`
- `idx_outbox_jobs_status_schedule` — `CREATE INDEX idx_outbox_jobs_status_schedule ON public.outbox_jobs USING btree (status, scheduled_at, priority)`
- `idx_outbox_jobs_trace_id` — `CREATE INDEX idx_outbox_jobs_trace_id ON public.outbox_jobs USING btree (trace_id) WHERE (trace_id IS NOT NULL)`
- `outbox_jobs_pkey` — `CREATE UNIQUE INDEX outbox_jobs_pkey ON public.outbox_jobs USING btree (id)`
- `outbox_jobs_workspace_id_dedupe_key_key` — `CREATE UNIQUE INDEX outbox_jobs_workspace_id_dedupe_key_key ON public.outbox_jobs USING btree (workspace_id, dedupe_key)`

### `broadcast_outbox`

- `broadcast_outbox_pkey` — `CREATE UNIQUE INDEX broadcast_outbox_pkey ON public.broadcast_outbox USING btree (id)`
- `idx_broadcast_outbox_ws_status_campaign` — `CREATE INDEX idx_broadcast_outbox_ws_status_campaign ON public.broadcast_outbox USING btree (workspace_id, status, campaign_id)`

### `messages`

- `idx_messages_conversation_created` — `CREATE INDEX idx_messages_conversation_created ON public.messages USING btree (conversation_id, created_at DESC)`
- `idx_messages_created_at` — `CREATE INDEX idx_messages_created_at ON public.messages USING btree (workspace_id, created_at)`
- `idx_messages_created_by` — `CREATE INDEX idx_messages_created_by ON public.messages USING btree (workspace_id, created_by) WHERE (created_by IS NOT NULL)`
- `idx_messages_search_vector` — `CREATE INDEX idx_messages_search_vector ON public.messages USING gin (search_vector)`
- `idx_messages_trace_id` — `CREATE INDEX idx_messages_trace_id ON public.messages USING btree (trace_id) WHERE (trace_id IS NOT NULL)`
- `idx_messages_workspace_status` — `CREATE INDEX idx_messages_workspace_status ON public.messages USING btree (workspace_id, status, created_at DESC)`
- `messages_media_sha256_idx` — `CREATE INDEX messages_media_sha256_idx ON public.messages USING btree (workspace_id, media_sha256) WHERE (media_sha256 IS NOT NULL)`
- `messages_pkey` — `CREATE UNIQUE INDEX messages_pkey ON public.messages USING btree (id)`
- `messages_widget_client_message_key` — `CREATE UNIQUE INDEX messages_widget_client_message_key ON public.messages USING btree (workspace_id, conversation_id, channel_id, client_message_id) WHERE ((client_message_id IS NOT NULL) AND (provider_message_id ~~ 'website_widget:%'::text))`
- `messages_workspace_id_client_message_id_key` — `CREATE UNIQUE INDEX messages_workspace_id_client_message_id_key ON public.messages USING btree (workspace_id, client_message_id)`
- `messages_workspace_id_provider_message_id_key` — `CREATE UNIQUE INDEX messages_workspace_id_provider_message_id_key ON public.messages USING btree (workspace_id, provider_message_id)`

### `conversations`

- `conversations_campaign_unresponded_idx` — `CREATE INDEX conversations_campaign_unresponded_idx ON public.conversations USING btree (campaign_id, last_message_at DESC) WHERE ((archived_at IS NULL) AND (campaign_id IS NOT NULL))`
- `conversations_closed_idx` — `CREATE INDEX conversations_closed_idx ON public.conversations USING btree (workspace_id, closed_at) WHERE (closed_at IS NOT NULL)`
- `conversations_pinned_idx` — `CREATE INDEX conversations_pinned_idx ON public.conversations USING btree (workspace_id, pinned_at DESC) WHERE (pinned_at IS NOT NULL)`
- `conversations_pkey` — `CREATE UNIQUE INDEX conversations_pkey ON public.conversations USING btree (id)`
- `conversations_sla_breached_idx` — `CREATE INDEX conversations_sla_breached_idx ON public.conversations USING btree (workspace_id, sla_breached) WHERE (sla_breached = true)`
- `conversations_sla_deadline_idx` — `CREATE INDEX conversations_sla_deadline_idx ON public.conversations USING btree (workspace_id, sla_deadline) WHERE ((sla_deadline IS NOT NULL) AND (sla_breached = false))`
- `conversations_workspace_archived_idx` — `CREATE INDEX conversations_workspace_archived_idx ON public.conversations USING btree (workspace_id, archived_at, last_message_at DESC)`
- `conversations_workspace_campaign_idx` — `CREATE INDEX conversations_workspace_campaign_idx ON public.conversations USING btree (workspace_id, campaign_id, last_message_at DESC) WHERE (campaign_id IS NOT NULL)`
- `conversations_workspace_id_id_unique` — `CREATE UNIQUE INDEX conversations_workspace_id_id_unique ON public.conversations USING btree (workspace_id, id)`
- `idx_conversations_assignee` — `CREATE INDEX idx_conversations_assignee ON public.conversations USING btree (workspace_id, assignee_user_id)`
- `idx_conversations_created_at` — `CREATE INDEX idx_conversations_created_at ON public.conversations USING btree (created_at)`
- `idx_conversations_last_message` — `CREATE INDEX idx_conversations_last_message ON public.conversations USING btree (workspace_id, last_message_at DESC)`
- `idx_conversations_workspace_status` — `CREATE INDEX idx_conversations_workspace_status ON public.conversations USING btree (workspace_id, status)`

### `webhook_events`

- `idx_webhook_events_payload_gin` — `CREATE INDEX idx_webhook_events_payload_gin ON public.webhook_events USING gin (payload)`
- `idx_webhook_events_status_received` — `CREATE INDEX idx_webhook_events_status_received ON public.webhook_events USING btree (processing_status, received_at)`
- `idx_webhook_events_trace_id` — `CREATE INDEX idx_webhook_events_trace_id ON public.webhook_events USING btree (trace_id) WHERE (trace_id IS NOT NULL)`
- `idx_webhook_events_workspace_received` — `CREATE INDEX idx_webhook_events_workspace_received ON public.webhook_events USING btree (workspace_id, received_at DESC)`
- `webhook_events_dedupe_key_key` — `CREATE UNIQUE INDEX webhook_events_dedupe_key_key ON public.webhook_events USING btree (dedupe_key)`
- `webhook_events_pkey` — `CREATE UNIQUE INDEX webhook_events_pkey ON public.webhook_events USING btree (id)`
- `webhook_events_source_delivery_id_key` — `CREATE UNIQUE INDEX webhook_events_source_delivery_id_key ON public.webhook_events USING btree (source, delivery_id)`

### `responder_runs`

- `idx_responder_runs_agent_execution` — `CREATE INDEX idx_responder_runs_agent_execution ON public.responder_runs USING btree (agent_execution_id) WHERE (agent_execution_id IS NOT NULL)`
- `idx_responder_runs_blocked_reasons_gin` — `CREATE INDEX idx_responder_runs_blocked_reasons_gin ON public.responder_runs USING gin (blocked_reasons)`
- `idx_responder_runs_safety_reasons_gin` — `CREATE INDEX idx_responder_runs_safety_reasons_gin ON public.responder_runs USING gin (safety_reasons)`
- `idx_responder_runs_workspace_draft_unique` — `CREATE UNIQUE INDEX idx_responder_runs_workspace_draft_unique ON public.responder_runs USING btree (workspace_id, draft_id) WHERE (draft_id IS NOT NULL)`
- `idx_responder_runs_workspace_inbound` — `CREATE INDEX idx_responder_runs_workspace_inbound ON public.responder_runs USING btree (workspace_id, inbound_message_id)`
- `idx_responder_runs_workspace_outbound` — `CREATE INDEX idx_responder_runs_workspace_outbound ON public.responder_runs USING btree (workspace_id, outbound_message_id) WHERE (outbound_message_id IS NOT NULL)`
- `idx_responder_runs_workspace_review` — `CREATE INDEX idx_responder_runs_workspace_review ON public.responder_runs USING btree (workspace_id, review_outcome, reviewed_at DESC)`
- `idx_responder_runs_workspace_route` — `CREATE INDEX idx_responder_runs_workspace_route ON public.responder_runs USING btree (workspace_id, route, started_at DESC) WHERE (route IS NOT NULL)`
- `idx_responder_runs_workspace_started` — `CREATE INDEX idx_responder_runs_workspace_started ON public.responder_runs USING btree (workspace_id, started_at DESC)`
- `responder_runs_pkey` — `CREATE UNIQUE INDEX responder_runs_pkey ON public.responder_runs USING btree (id)`
- `responder_runs_workspace_id_idempotency_key_key` — `CREATE UNIQUE INDEX responder_runs_workspace_id_idempotency_key_key ON public.responder_runs USING btree (workspace_id, idempotency_key)`

### `message_drafts`

- `idx_message_drafts_conversation_status` — `CREATE INDEX idx_message_drafts_conversation_status ON public.message_drafts USING btree (conversation_id, status, proposed_at DESC)`
- `idx_message_drafts_workspace_created` — `CREATE INDEX idx_message_drafts_workspace_created ON public.message_drafts USING btree (workspace_id, proposed_at DESC)`
- `idx_message_drafts_workspace_idempotency` — `CREATE UNIQUE INDEX idx_message_drafts_workspace_idempotency ON public.message_drafts USING btree (workspace_id, idempotency_key) WHERE (idempotency_key IS NOT NULL)`
- `idx_message_drafts_workspace_inbound` — `CREATE INDEX idx_message_drafts_workspace_inbound ON public.message_drafts USING btree (workspace_id, inbound_message_id)`
- `message_drafts_pkey` — `CREATE UNIQUE INDEX message_drafts_pkey ON public.message_drafts USING btree (id)`

### `llm_usage_events`

- `idx_llm_usage_events_request_id` — `CREATE UNIQUE INDEX idx_llm_usage_events_request_id ON public.llm_usage_events USING btree (workspace_id, request_id) WHERE (request_id IS NOT NULL)`
- `idx_llm_usage_events_source` — `CREATE INDEX idx_llm_usage_events_source ON public.llm_usage_events USING btree (source, created_at DESC)`
- `idx_llm_usage_events_workspace_created` — `CREATE INDEX idx_llm_usage_events_workspace_created ON public.llm_usage_events USING btree (workspace_id, created_at DESC)`
- `idx_llm_usage_events_workspace_model` — `CREATE INDEX idx_llm_usage_events_workspace_model ON public.llm_usage_events USING btree (workspace_id, model)`
- `idx_llm_usage_events_workspace_occurred` — `CREATE INDEX idx_llm_usage_events_workspace_occurred ON public.llm_usage_events USING btree (workspace_id, occurred_at DESC)`
- `idx_llm_usage_events_workspace_source` — `CREATE INDEX idx_llm_usage_events_workspace_source ON public.llm_usage_events USING btree (workspace_id, source)`
- `llm_usage_events_pkey` — `CREATE UNIQUE INDEX llm_usage_events_pkey ON public.llm_usage_events USING btree (id)`
- `llm_usage_ws_model_idx` — `CREATE INDEX llm_usage_ws_model_idx ON public.llm_usage_events USING btree (workspace_id, model, created_at DESC)`
- `llm_usage_ws_source_idx` — `CREATE INDEX llm_usage_ws_source_idx ON public.llm_usage_events USING btree (workspace_id, source, created_at DESC)`
- `llm_usage_ws_time_idx` — `CREATE INDEX llm_usage_ws_time_idx ON public.llm_usage_events USING btree (workspace_id, created_at DESC)`

### `analytics_daily_message_volume`

- `analytics_daily_message_volume_pkey` — `CREATE UNIQUE INDEX analytics_daily_message_volume_pkey ON public.analytics_daily_message_volume USING btree (id)`
- `idx_admv_workspace_date` — `CREATE UNIQUE INDEX idx_admv_workspace_date ON public.analytics_daily_message_volume USING btree (workspace_id, date)`
- `idx_admv_workspace_date_range` — `CREATE INDEX idx_admv_workspace_date_range ON public.analytics_daily_message_volume USING btree (workspace_id, date DESC)`

### `analytics_daily_agent_usage`

- `analytics_daily_agent_usage_pkey` — `CREATE UNIQUE INDEX analytics_daily_agent_usage_pkey ON public.analytics_daily_agent_usage USING btree (id)`
- `idx_adau_workspace_date_agent` — `CREATE UNIQUE INDEX idx_adau_workspace_date_agent ON public.analytics_daily_agent_usage USING btree (workspace_id, date, agent_id)`
- `idx_adau_workspace_date_range` — `CREATE INDEX idx_adau_workspace_date_range ON public.analytics_daily_agent_usage USING btree (workspace_id, date DESC)`

### `analytics_daily_token_spend`

- `analytics_daily_token_spend_pkey` — `CREATE UNIQUE INDEX analytics_daily_token_spend_pkey ON public.analytics_daily_token_spend USING btree (id)`
- `idx_adts_workspace_date_model` — `CREATE UNIQUE INDEX idx_adts_workspace_date_model ON public.analytics_daily_token_spend USING btree (workspace_id, date, model)`
- `idx_adts_workspace_date_range` — `CREATE INDEX idx_adts_workspace_date_range ON public.analytics_daily_token_spend USING btree (workspace_id, date DESC)`

### `message_events`

- `idx_message_events_message` — `CREATE INDEX idx_message_events_message ON public.message_events USING btree (message_id, created_at DESC)`
- `message_events_pkey` — `CREATE UNIQUE INDEX message_events_pkey ON public.message_events USING btree (id)`
- `message_events_workspace_id_provider_event_id_key` — `CREATE UNIQUE INDEX message_events_workspace_id_provider_event_id_key ON public.message_events USING btree (workspace_id, provider_event_id)`

### `message_click_events`

- `message_click_events_message_idx` — `CREATE INDEX message_click_events_message_idx ON public.message_click_events USING btree (message_id)`
- `message_click_events_pkey` — `CREATE UNIQUE INDEX message_click_events_pkey ON public.message_click_events USING btree (id)`
- `message_click_events_workspace_idx` — `CREATE INDEX message_click_events_workspace_idx ON public.message_click_events USING btree (workspace_id)`

### `journey_runs`

- `journey_runs_contact_idx` — `CREATE INDEX journey_runs_contact_idx ON public.journey_runs USING btree (contact_id, status)`
- `journey_runs_pkey` — `CREATE UNIQUE INDEX journey_runs_pkey ON public.journey_runs USING btree (id)`
- `journey_runs_workspace_idx` — `CREATE INDEX journey_runs_workspace_idx ON public.journey_runs USING btree (workspace_id, status)`

### `journey_run_waits`

- `journey_run_waits_contact_idx` — `CREATE INDEX journey_run_waits_contact_idx ON public.journey_run_waits USING btree (contact_id, expires_at)`
- `journey_run_waits_pkey` — `CREATE UNIQUE INDEX journey_run_waits_pkey ON public.journey_run_waits USING btree (id)`
- `journey_run_waits_workspace_contact_channel_expires_idx` — `CREATE INDEX journey_run_waits_workspace_contact_channel_expires_idx ON public.journey_run_waits USING btree (workspace_id, contact_id, channel_id, expires_at)`

### `inbound_webhook_runs`

- `idx_inbound_webhook_runs_config_created` — `CREATE INDEX idx_inbound_webhook_runs_config_created ON public.inbound_webhook_runs USING btree (config_id, created_at DESC)`
- `idx_inbound_webhook_runs_config_idempotency` — `CREATE UNIQUE INDEX idx_inbound_webhook_runs_config_idempotency ON public.inbound_webhook_runs USING btree (config_id, idempotency_key) WHERE ((idempotency_key IS NOT NULL) AND (signature_valid = true))`
- `idx_inbound_webhook_runs_workspace_created` — `CREATE INDEX idx_inbound_webhook_runs_workspace_created ON public.inbound_webhook_runs USING btree (workspace_id, created_at DESC)`
- `inbound_webhook_runs_pkey` — `CREATE UNIQUE INDEX inbound_webhook_runs_pkey ON public.inbound_webhook_runs USING btree (id)`

## All indexes

| table | index | definition |
|---|---|---|
| `account_alerts` | `account_alerts_pkey` | `CREATE UNIQUE INDEX account_alerts_pkey ON public.account_alerts USING btree (id)` |
| `account_alerts` | `account_alerts_workspace_id_dedupe_key_key` | `CREATE UNIQUE INDEX account_alerts_workspace_id_dedupe_key_key ON public.account_alerts USING btree (workspace_id, dedupe_key)` |
| `account_alerts` | `idx_account_alerts_payload_gin` | `CREATE INDEX idx_account_alerts_payload_gin ON public.account_alerts USING gin (payload)` |
| `account_alerts` | `idx_account_alerts_webhook_event` | `CREATE INDEX idx_account_alerts_webhook_event ON public.account_alerts USING btree (webhook_event_id)` |
| `account_alerts` | `idx_account_alerts_workspace_alert_timestamp` | `CREATE INDEX idx_account_alerts_workspace_alert_timestamp ON public.account_alerts USING btree (workspace_id, alert_timestamp DESC)` |
| `account_alerts` | `idx_account_alerts_workspace_channel` | `CREATE INDEX idx_account_alerts_workspace_channel ON public.account_alerts USING btree (workspace_id, channel_id, created_at DESC)` |
| `agent_ab_tests` | `agent_ab_tests_pkey` | `CREATE UNIQUE INDEX agent_ab_tests_pkey ON public.agent_ab_tests USING btree (id)` |
| `agent_ab_tests` | `agent_ab_tests_workspace_agent_active_idx` | `CREATE INDEX agent_ab_tests_workspace_agent_active_idx ON public.agent_ab_tests USING btree (workspace_id, agent_id) WHERE (is_active = true)` |
| `agent_evaluations` | `agent_evaluations_pkey` | `CREATE UNIQUE INDEX agent_evaluations_pkey ON public.agent_evaluations USING btree (id)` |
| `agent_evaluations` | `agent_evaluations_workspace_agent_created_idx` | `CREATE INDEX agent_evaluations_workspace_agent_created_idx ON public.agent_evaluations USING btree (workspace_id, agent_id, created_at DESC)` |
| `ai_agent_executions` | `ai_agent_executions_pkey` | `CREATE UNIQUE INDEX ai_agent_executions_pkey ON public.ai_agent_executions USING btree (id)` |
| `ai_agent_executions` | `idx_agent_executions_agent_created` | `CREATE INDEX idx_agent_executions_agent_created ON public.ai_agent_executions USING btree (agent_id, created_at DESC)` |
| `ai_agent_executions` | `idx_agent_executions_workspace_created` | `CREATE INDEX idx_agent_executions_workspace_created ON public.ai_agent_executions USING btree (workspace_id, created_at DESC)` |
| `ai_agents` | `ai_agents_pkey` | `CREATE UNIQUE INDEX ai_agents_pkey ON public.ai_agents USING btree (id)` |
| `ai_agents` | `ai_agents_workspace_id_idx` | `CREATE INDEX ai_agents_workspace_id_idx ON public.ai_agents USING btree (workspace_id)` |
| `ai_thread_messages` | `ai_thread_messages_pkey` | `CREATE UNIQUE INDEX ai_thread_messages_pkey ON public.ai_thread_messages USING btree (id)` |
| `ai_threads` | `ai_threads_pkey` | `CREATE UNIQUE INDEX ai_threads_pkey ON public.ai_threads USING btree (id)` |
| `analytics_daily_agent_usage` | `analytics_daily_agent_usage_pkey` | `CREATE UNIQUE INDEX analytics_daily_agent_usage_pkey ON public.analytics_daily_agent_usage USING btree (id)` |
| `analytics_daily_agent_usage` | `idx_adau_workspace_date_agent` | `CREATE UNIQUE INDEX idx_adau_workspace_date_agent ON public.analytics_daily_agent_usage USING btree (workspace_id, date, agent_id)` |
| `analytics_daily_agent_usage` | `idx_adau_workspace_date_range` | `CREATE INDEX idx_adau_workspace_date_range ON public.analytics_daily_agent_usage USING btree (workspace_id, date DESC)` |
| `analytics_daily_message_volume` | `analytics_daily_message_volume_pkey` | `CREATE UNIQUE INDEX analytics_daily_message_volume_pkey ON public.analytics_daily_message_volume USING btree (id)` |
| `analytics_daily_message_volume` | `idx_admv_workspace_date` | `CREATE UNIQUE INDEX idx_admv_workspace_date ON public.analytics_daily_message_volume USING btree (workspace_id, date)` |
| `analytics_daily_message_volume` | `idx_admv_workspace_date_range` | `CREATE INDEX idx_admv_workspace_date_range ON public.analytics_daily_message_volume USING btree (workspace_id, date DESC)` |
| `analytics_daily_token_spend` | `analytics_daily_token_spend_pkey` | `CREATE UNIQUE INDEX analytics_daily_token_spend_pkey ON public.analytics_daily_token_spend USING btree (id)` |
| `analytics_daily_token_spend` | `idx_adts_workspace_date_model` | `CREATE UNIQUE INDEX idx_adts_workspace_date_model ON public.analytics_daily_token_spend USING btree (workspace_id, date, model)` |
| `analytics_daily_token_spend` | `idx_adts_workspace_date_range` | `CREATE INDEX idx_adts_workspace_date_range ON public.analytics_daily_token_spend USING btree (workspace_id, date DESC)` |
| `api_keys` | `api_keys_pkey` | `CREATE UNIQUE INDEX api_keys_pkey ON public.api_keys USING btree (id)` |
| `api_keys` | `idx_api_keys_hash_lookup` | `CREATE INDEX idx_api_keys_hash_lookup ON public.api_keys USING btree (key_hash) WHERE (revoked_at IS NULL)` |
| `api_keys` | `idx_api_keys_key_hash` | `CREATE UNIQUE INDEX idx_api_keys_key_hash ON public.api_keys USING btree (key_hash)` |
| `api_keys` | `idx_api_keys_workspace` | `CREATE INDEX idx_api_keys_workspace ON public.api_keys USING btree (workspace_id, created_at DESC)` |
| `app_releases` | `app_releases_pkey` | `CREATE UNIQUE INDEX app_releases_pkey ON public.app_releases USING btree (id)` |
| `app_releases` | `app_releases_released_at_desc_idx` | `CREATE INDEX app_releases_released_at_desc_idx ON public.app_releases USING btree (released_at DESC)` |
| `app_releases` | `app_releases_version_key` | `CREATE UNIQUE INDEX app_releases_version_key ON public.app_releases USING btree (version)` |
| `asset_files` | `asset_files_pkey` | `CREATE UNIQUE INDEX asset_files_pkey ON public.asset_files USING btree (id)` |
| `asset_files` | `idx_asset_files_type` | `CREATE INDEX idx_asset_files_type ON public.asset_files USING btree (workspace_id, asset_type)` |
| `asset_files` | `idx_asset_files_workspace` | `CREATE INDEX idx_asset_files_workspace ON public.asset_files USING btree (workspace_id, created_at DESC)` |
| `assignment_rules` | `assignment_rules_pkey` | `CREATE UNIQUE INDEX assignment_rules_pkey ON public.assignment_rules USING btree (id)` |
| `assignment_rules` | `idx_assignment_rules_workspace_active` | `CREATE INDEX idx_assignment_rules_workspace_active ON public.assignment_rules USING btree (workspace_id) WHERE (is_active = true)` |
| `assignment_rules` | `idx_assignment_rules_workspace_id` | `CREATE INDEX idx_assignment_rules_workspace_id ON public.assignment_rules USING btree (workspace_id)` |
| `audit_logs` | `audit_logs_pkey` | `CREATE UNIQUE INDEX audit_logs_pkey ON public.audit_logs USING btree (id)` |
| `audit_logs` | `idx_audit_logs_action` | `CREATE INDEX idx_audit_logs_action ON public.audit_logs USING btree (workspace_id, action)` |
| `audit_logs` | `idx_audit_logs_actor` | `CREATE INDEX idx_audit_logs_actor ON public.audit_logs USING btree (workspace_id, actor_user_id)` |
| `audit_logs` | `idx_audit_logs_created_at` | `CREATE INDEX idx_audit_logs_created_at ON public.audit_logs USING btree (workspace_id, created_at) WHERE (workspace_id IS NOT NULL)` |
| `audit_logs` | `idx_audit_logs_resource_type` | `CREATE INDEX idx_audit_logs_resource_type ON public.audit_logs USING btree (workspace_id, resource_type)` |
| `audit_logs` | `idx_audit_logs_trace_id` | `CREATE INDEX idx_audit_logs_trace_id ON public.audit_logs USING btree (trace_id) WHERE (trace_id IS NOT NULL)` |
| `audit_logs` | `idx_audit_logs_workspace_created` | `CREATE INDEX idx_audit_logs_workspace_created ON public.audit_logs USING btree (workspace_id, created_at DESC)` |
| `broadcast_outbox` | `broadcast_outbox_pkey` | `CREATE UNIQUE INDEX broadcast_outbox_pkey ON public.broadcast_outbox USING btree (id)` |
| `broadcast_outbox` | `idx_broadcast_outbox_ws_status_campaign` | `CREATE INDEX idx_broadcast_outbox_ws_status_campaign ON public.broadcast_outbox USING btree (workspace_id, status, campaign_id)` |
| `campaign_mm_metrics` | `campaign_mm_metrics_campaign_id_idx` | `CREATE INDEX campaign_mm_metrics_campaign_id_idx ON public.campaign_mm_metrics USING btree (campaign_id)` |
| `campaign_mm_metrics` | `campaign_mm_metrics_pkey` | `CREATE UNIQUE INDEX campaign_mm_metrics_pkey ON public.campaign_mm_metrics USING btree (campaign_id, date)` |
| `campaign_recipient_client_contexts` | `campaign_recipient_client_contexts_campaign_contact_uidx` | `CREATE UNIQUE INDEX campaign_recipient_client_contexts_campaign_contact_uidx ON public.campaign_recipient_client_contexts USING btree (workspace_id, campaign_id, contact_id)` |
| `campaign_recipient_client_contexts` | `campaign_recipient_client_contexts_campaign_idx` | `CREATE INDEX campaign_recipient_client_contexts_campaign_idx ON public.campaign_recipient_client_contexts USING btree (workspace_id, campaign_id)` |
| `campaign_recipient_client_contexts` | `campaign_recipient_client_contexts_contact_idx` | `CREATE INDEX campaign_recipient_client_contexts_contact_idx ON public.campaign_recipient_client_contexts USING btree (workspace_id, contact_id, snapshot_at DESC)` |
| `campaign_recipient_client_contexts` | `campaign_recipient_client_contexts_pkey` | `CREATE UNIQUE INDEX campaign_recipient_client_contexts_pkey ON public.campaign_recipient_client_contexts USING btree (id)` |
| `campaign_recipient_client_contexts` | `campaign_recipient_client_contexts_recipient_uidx` | `CREATE UNIQUE INDEX campaign_recipient_client_contexts_recipient_uidx ON public.campaign_recipient_client_contexts USING btree (workspace_id, campaign_recipient_id)` |
| `campaign_recipients` | `campaign_recipients_campaign_id_contact_id_key` | `CREATE UNIQUE INDEX campaign_recipients_campaign_id_contact_id_key ON public.campaign_recipients USING btree (campaign_id, contact_id)` |
| `campaign_recipients` | `campaign_recipients_context_scope_uidx` | `CREATE UNIQUE INDEX campaign_recipients_context_scope_uidx ON public.campaign_recipients USING btree (workspace_id, campaign_id, contact_id, id)` |
| `campaign_recipients` | `campaign_recipients_pkey` | `CREATE UNIQUE INDEX campaign_recipients_pkey ON public.campaign_recipients USING btree (id)` |
| `campaign_recipients` | `idx_campaign_recipients_campaign_status` | `CREATE INDEX idx_campaign_recipients_campaign_status ON public.campaign_recipients USING btree (campaign_id, status)` |
| `campaign_recipients` | `idx_campaign_recipients_response_button` | `CREATE INDEX idx_campaign_recipients_response_button ON public.campaign_recipients USING btree (workspace_id, campaign_id, response_button_id) WHERE (response_button_id IS NOT NULL)` |
| `campaigns` | `campaigns_pkey` | `CREATE UNIQUE INDEX campaigns_pkey ON public.campaigns USING btree (id)` |
| `campaigns` | `campaigns_workspace_id_id_uidx` | `CREATE UNIQUE INDEX campaigns_workspace_id_id_uidx ON public.campaigns USING btree (workspace_id, id)` |
| `campaigns` | `idx_campaigns_workspace_status` | `CREATE INDEX idx_campaigns_workspace_status ON public.campaigns USING btree (workspace_id, status)` |
| `channels` | `channels_id_workspace_provider_idx` | `CREATE UNIQUE INDEX channels_id_workspace_provider_idx ON public.channels USING btree (id, workspace_id, provider)` |
| `channels` | `channels_pkey` | `CREATE UNIQUE INDEX channels_pkey ON public.channels USING btree (id)` |
| `channels` | `channels_provider_account_id_idx` | `CREATE INDEX channels_provider_account_id_idx ON public.channels USING btree (provider_account_id)` |
| `channels` | `channels_workspace_id_phone_number_e164_key` | `CREATE UNIQUE INDEX channels_workspace_id_phone_number_e164_key ON public.channels USING btree (workspace_id, phone_number_e164)` |
| `channels` | `channels_workspace_id_phone_number_id_key` | `CREATE UNIQUE INDEX channels_workspace_id_phone_number_id_key ON public.channels USING btree (workspace_id, phone_number_id)` |
| `channels` | `idx_channels_workspace_active` | `CREATE INDEX idx_channels_workspace_active ON public.channels USING btree (workspace_id, is_active)` |
| `consent_events` | `consent_events_pkey` | `CREATE UNIQUE INDEX consent_events_pkey ON public.consent_events USING btree (id)` |
| `consent_events` | `idx_consent_events_contact_created` | `CREATE INDEX idx_consent_events_contact_created ON public.consent_events USING btree (workspace_id, contact_id, created_at DESC)` |
| `consent_events` | `idx_consent_events_event_type_created` | `CREATE INDEX idx_consent_events_event_type_created ON public.consent_events USING btree (workspace_id, event_type, created_at DESC)` |
| `contact_field_definitions` | `contact_field_definitions_pkey` | `CREATE UNIQUE INDEX contact_field_definitions_pkey ON public.contact_field_definitions USING btree (id)` |
| `contact_field_definitions` | `contact_field_definitions_workspace_id_idx` | `CREATE INDEX contact_field_definitions_workspace_id_idx ON public.contact_field_definitions USING btree (workspace_id)` |
| `contact_field_definitions` | `contact_field_definitions_workspace_name_unique` | `CREATE UNIQUE INDEX contact_field_definitions_workspace_name_unique ON public.contact_field_definitions USING btree (workspace_id, name)` |
| `contact_import_jobs` | `contact_import_jobs_pkey` | `CREATE UNIQUE INDEX contact_import_jobs_pkey ON public.contact_import_jobs USING btree (id)` |
| `contact_import_jobs` | `idx_contact_import_jobs_status` | `CREATE INDEX idx_contact_import_jobs_status ON public.contact_import_jobs USING btree (status) WHERE (status = ANY (ARRAY['pending'::text, 'processing'::text]))` |
| `contact_import_jobs` | `idx_contact_import_jobs_workspace` | `CREATE INDEX idx_contact_import_jobs_workspace ON public.contact_import_jobs USING btree (workspace_id, created_at DESC)` |
| `contact_merge_suggestions` | `contact_merge_suggestions_pending_key` | `CREATE UNIQUE INDEX contact_merge_suggestions_pending_key ON public.contact_merge_suggestions USING btree (workspace_id, source_contact_id, target_contact_id, reason) WHERE (status = 'pending'::text)` |
| `contact_merge_suggestions` | `contact_merge_suggestions_pkey` | `CREATE UNIQUE INDEX contact_merge_suggestions_pkey ON public.contact_merge_suggestions USING btree (id)` |
| `contact_notes` | `contact_notes_pkey` | `CREATE UNIQUE INDEX contact_notes_pkey ON public.contact_notes USING btree (id)` |
| `contact_notes` | `idx_contact_notes_contact` | `CREATE INDEX idx_contact_notes_contact ON public.contact_notes USING btree (contact_id)` |
| `contact_notes` | `idx_contact_notes_workspace` | `CREATE INDEX idx_contact_notes_workspace ON public.contact_notes USING btree (workspace_id)` |
| `contact_tag_links` | `contact_tag_links_pkey` | `CREATE UNIQUE INDEX contact_tag_links_pkey ON public.contact_tag_links USING btree (contact_id, tag_id)` |
| `contact_tag_links` | `idx_contact_tag_links_tag` | `CREATE INDEX idx_contact_tag_links_tag ON public.contact_tag_links USING btree (tag_id)` |
| `contacts` | `contacts_last_seen_idx` | `CREATE INDEX contacts_last_seen_idx ON public.contacts USING btree (workspace_id, last_seen_at DESC) WHERE (last_seen_at IS NOT NULL)` |
| `contacts` | `contacts_pkey` | `CREATE UNIQUE INDEX contacts_pkey ON public.contacts USING btree (id)` |
| `contacts` | `contacts_workspace_id_external_reference_id_key` | `CREATE UNIQUE INDEX contacts_workspace_id_external_reference_id_key ON public.contacts USING btree (workspace_id, external_reference_id)` |
| `contacts` | `contacts_workspace_id_id_uidx` | `CREATE UNIQUE INDEX contacts_workspace_id_id_uidx ON public.contacts USING btree (workspace_id, id)` |
| `contacts` | `contacts_workspace_id_phone_e164_key` | `CREATE UNIQUE INDEX contacts_workspace_id_phone_e164_key ON public.contacts USING btree (workspace_id, phone_e164)` |
| `contacts` | `contacts_workspace_lower_email_idx` | `CREATE INDEX contacts_workspace_lower_email_idx ON public.contacts USING btree (workspace_id, lower(email)) WHERE (email IS NOT NULL)` |
| `contacts` | `idx_contacts_deleted_at` | `CREATE INDEX idx_contacts_deleted_at ON public.contacts USING btree (workspace_id, deleted_at) WHERE (deleted_at IS NOT NULL)` |
| `contacts` | `idx_contacts_workspace_consent_state` | `CREATE INDEX idx_contacts_workspace_consent_state ON public.contacts USING btree (workspace_id, consent_state)` |
| `contacts` | `idx_contacts_workspace_last_inbound` | `CREATE INDEX idx_contacts_workspace_last_inbound ON public.contacts USING btree (workspace_id, last_inbound_at DESC)` |
| `contacts` | `idx_contacts_workspace_status` | `CREATE INDEX idx_contacts_workspace_status ON public.contacts USING btree (workspace_id, subscriber_status)` |
| `conversation_assignees` | `conversation_assignees_pkey` | `CREATE UNIQUE INDEX conversation_assignees_pkey ON public.conversation_assignees USING btree (conversation_id, user_id)` |
| `conversation_assignees` | `conversation_assignees_workspace_conversation_idx` | `CREATE INDEX conversation_assignees_workspace_conversation_idx ON public.conversation_assignees USING btree (workspace_id, conversation_id)` |
| `conversation_assignees` | `conversation_assignees_workspace_user_idx` | `CREATE INDEX conversation_assignees_workspace_user_idx ON public.conversation_assignees USING btree (workspace_id, user_id, assigned_at DESC)` |
| `conversation_attributions` | `conversation_attributions_first_touch_uidx` | `CREATE UNIQUE INDEX conversation_attributions_first_touch_uidx ON public.conversation_attributions USING btree (workspace_id, conversation_id, provider, source_id, first_message_id)` |
| `conversation_attributions` | `conversation_attributions_pkey` | `CREATE UNIQUE INDEX conversation_attributions_pkey ON public.conversation_attributions USING btree (id)` |
| `conversation_attributions` | `conversation_attributions_workspace_conversation_idx` | `CREATE INDEX conversation_attributions_workspace_conversation_idx ON public.conversation_attributions USING btree (workspace_id, conversation_id, first_seen_at DESC)` |
| `conversation_attributions` | `conversation_attributions_workspace_source_idx` | `CREATE INDEX conversation_attributions_workspace_source_idx ON public.conversation_attributions USING btree (workspace_id, provider, source_type, source_id, first_seen_at DESC)` |
| `conversation_label_links` | `conversation_label_links_conversation_id_idx` | `CREATE INDEX conversation_label_links_conversation_id_idx ON public.conversation_label_links USING btree (conversation_id)` |
| `conversation_label_links` | `conversation_label_links_label_id_idx` | `CREATE INDEX conversation_label_links_label_id_idx ON public.conversation_label_links USING btree (label_id)` |
| `conversation_label_links` | `conversation_label_links_pkey` | `CREATE UNIQUE INDEX conversation_label_links_pkey ON public.conversation_label_links USING btree (conversation_id, label_id)` |
| `conversation_labels` | `conversation_labels_pkey` | `CREATE UNIQUE INDEX conversation_labels_pkey ON public.conversation_labels USING btree (id)` |
| `conversation_labels` | `conversation_labels_workspace_id_idx` | `CREATE INDEX conversation_labels_workspace_id_idx ON public.conversation_labels USING btree (workspace_id)` |
| `conversation_labels` | `conversation_labels_workspace_name_unique` | `CREATE UNIQUE INDEX conversation_labels_workspace_name_unique ON public.conversation_labels USING btree (workspace_id, name)` |
| `conversation_notes` | `conversation_notes_pkey` | `CREATE UNIQUE INDEX conversation_notes_pkey ON public.conversation_notes USING btree (id)` |
| `conversation_notes` | `conversation_notes_workspace_conversation_created_idx` | `CREATE INDEX conversation_notes_workspace_conversation_created_idx ON public.conversation_notes USING btree (workspace_id, conversation_id, created_at)` |
| `conversation_review_requests` | `conversation_review_requests_one_open_idx` | `CREATE UNIQUE INDEX conversation_review_requests_one_open_idx ON public.conversation_review_requests USING btree (workspace_id, conversation_id) WHERE (closed_at IS NULL)` |
| `conversation_review_requests` | `conversation_review_requests_pkey` | `CREATE UNIQUE INDEX conversation_review_requests_pkey ON public.conversation_review_requests USING btree (id)` |
| `conversation_review_requests` | `conversation_review_requests_workspace_closed_idx` | `CREATE INDEX conversation_review_requests_workspace_closed_idx ON public.conversation_review_requests USING btree (workspace_id, closed_at DESC) WHERE (closed_at IS NOT NULL)` |
| `conversation_review_requests` | `conversation_review_requests_workspace_open_idx` | `CREATE INDEX conversation_review_requests_workspace_open_idx ON public.conversation_review_requests USING btree (workspace_id, assigned_at DESC) WHERE (closed_at IS NULL)` |
| `conversations` | `conversations_campaign_unresponded_idx` | `CREATE INDEX conversations_campaign_unresponded_idx ON public.conversations USING btree (campaign_id, last_message_at DESC) WHERE ((archived_at IS NULL) AND (campaign_id IS NOT NULL))` |
| `conversations` | `conversations_closed_idx` | `CREATE INDEX conversations_closed_idx ON public.conversations USING btree (workspace_id, closed_at) WHERE (closed_at IS NOT NULL)` |
| `conversations` | `conversations_pinned_idx` | `CREATE INDEX conversations_pinned_idx ON public.conversations USING btree (workspace_id, pinned_at DESC) WHERE (pinned_at IS NOT NULL)` |
| `conversations` | `conversations_pkey` | `CREATE UNIQUE INDEX conversations_pkey ON public.conversations USING btree (id)` |
| `conversations` | `conversations_sla_breached_idx` | `CREATE INDEX conversations_sla_breached_idx ON public.conversations USING btree (workspace_id, sla_breached) WHERE (sla_breached = true)` |
| `conversations` | `conversations_sla_deadline_idx` | `CREATE INDEX conversations_sla_deadline_idx ON public.conversations USING btree (workspace_id, sla_deadline) WHERE ((sla_deadline IS NOT NULL) AND (sla_breached = false))` |
| `conversations` | `conversations_workspace_archived_idx` | `CREATE INDEX conversations_workspace_archived_idx ON public.conversations USING btree (workspace_id, archived_at, last_message_at DESC)` |
| `conversations` | `conversations_workspace_campaign_idx` | `CREATE INDEX conversations_workspace_campaign_idx ON public.conversations USING btree (workspace_id, campaign_id, last_message_at DESC) WHERE (campaign_id IS NOT NULL)` |
| `conversations` | `conversations_workspace_id_id_unique` | `CREATE UNIQUE INDEX conversations_workspace_id_id_unique ON public.conversations USING btree (workspace_id, id)` |
| `conversations` | `idx_conversations_assignee` | `CREATE INDEX idx_conversations_assignee ON public.conversations USING btree (workspace_id, assignee_user_id)` |
| `conversations` | `idx_conversations_created_at` | `CREATE INDEX idx_conversations_created_at ON public.conversations USING btree (created_at)` |
| `conversations` | `idx_conversations_last_message` | `CREATE INDEX idx_conversations_last_message ON public.conversations USING btree (workspace_id, last_message_at DESC)` |
| `conversations` | `idx_conversations_workspace_status` | `CREATE INDEX idx_conversations_workspace_status ON public.conversations USING btree (workspace_id, status)` |
| `inbound_webhook_configs` | `idx_inbound_webhook_configs_enabled` | `CREATE INDEX idx_inbound_webhook_configs_enabled ON public.inbound_webhook_configs USING btree (slug) WHERE (is_enabled = true)` |
| `inbound_webhook_configs` | `idx_inbound_webhook_configs_slug` | `CREATE UNIQUE INDEX idx_inbound_webhook_configs_slug ON public.inbound_webhook_configs USING btree (slug)` |
| `inbound_webhook_configs` | `idx_inbound_webhook_configs_workspace` | `CREATE INDEX idx_inbound_webhook_configs_workspace ON public.inbound_webhook_configs USING btree (workspace_id, created_at DESC)` |
| `inbound_webhook_configs` | `idx_inbound_webhook_configs_workspace_slug` | `CREATE UNIQUE INDEX idx_inbound_webhook_configs_workspace_slug ON public.inbound_webhook_configs USING btree (workspace_id, slug)` |
| `inbound_webhook_configs` | `inbound_webhook_configs_pkey` | `CREATE UNIQUE INDEX inbound_webhook_configs_pkey ON public.inbound_webhook_configs USING btree (id)` |
| `inbound_webhook_runs` | `idx_inbound_webhook_runs_config_created` | `CREATE INDEX idx_inbound_webhook_runs_config_created ON public.inbound_webhook_runs USING btree (config_id, created_at DESC)` |
| `inbound_webhook_runs` | `idx_inbound_webhook_runs_config_idempotency` | `CREATE UNIQUE INDEX idx_inbound_webhook_runs_config_idempotency ON public.inbound_webhook_runs USING btree (config_id, idempotency_key) WHERE ((idempotency_key IS NOT NULL) AND (signature_valid = true))` |
| `inbound_webhook_runs` | `idx_inbound_webhook_runs_workspace_created` | `CREATE INDEX idx_inbound_webhook_runs_workspace_created ON public.inbound_webhook_runs USING btree (workspace_id, created_at DESC)` |
| `inbound_webhook_runs` | `inbound_webhook_runs_pkey` | `CREATE UNIQUE INDEX inbound_webhook_runs_pkey ON public.inbound_webhook_runs USING btree (id)` |
| `journey_run_waits` | `journey_run_waits_contact_idx` | `CREATE INDEX journey_run_waits_contact_idx ON public.journey_run_waits USING btree (contact_id, expires_at)` |
| `journey_run_waits` | `journey_run_waits_pkey` | `CREATE UNIQUE INDEX journey_run_waits_pkey ON public.journey_run_waits USING btree (id)` |
| `journey_run_waits` | `journey_run_waits_workspace_contact_channel_expires_idx` | `CREATE INDEX journey_run_waits_workspace_contact_channel_expires_idx ON public.journey_run_waits USING btree (workspace_id, contact_id, channel_id, expires_at)` |
| `journey_runs` | `journey_runs_contact_idx` | `CREATE INDEX journey_runs_contact_idx ON public.journey_runs USING btree (contact_id, status)` |
| `journey_runs` | `journey_runs_pkey` | `CREATE UNIQUE INDEX journey_runs_pkey ON public.journey_runs USING btree (id)` |
| `journey_runs` | `journey_runs_workspace_idx` | `CREATE INDEX journey_runs_workspace_idx ON public.journey_runs USING btree (workspace_id, status)` |
| `journey_versions` | `journey_versions_journey_id_idx` | `CREATE INDEX journey_versions_journey_id_idx ON public.journey_versions USING btree (journey_id, version_number DESC)` |
| `journey_versions` | `journey_versions_journey_id_version_number_key` | `CREATE UNIQUE INDEX journey_versions_journey_id_version_number_key ON public.journey_versions USING btree (journey_id, version_number)` |
| `journey_versions` | `journey_versions_pkey` | `CREATE UNIQUE INDEX journey_versions_pkey ON public.journey_versions USING btree (id)` |
| `journeys` | `journeys_pkey` | `CREATE UNIQUE INDEX journeys_pkey ON public.journeys USING btree (id)` |
| `journeys` | `journeys_workspace_id_name_version_key` | `CREATE UNIQUE INDEX journeys_workspace_id_name_version_key ON public.journeys USING btree (workspace_id, name, version)` |
| `llm_model_pricing` | `idx_llm_model_pricing_model` | `CREATE UNIQUE INDEX idx_llm_model_pricing_model ON public.llm_model_pricing USING btree (model)` |
| `llm_model_pricing` | `idx_llm_model_pricing_provider_model_eff` | `CREATE UNIQUE INDEX idx_llm_model_pricing_provider_model_eff ON public.llm_model_pricing USING btree (provider, model, effective_from)` |
| `llm_model_pricing` | `llm_model_pricing_model_key` | `CREATE UNIQUE INDEX llm_model_pricing_model_key ON public.llm_model_pricing USING btree (model)` |
| `llm_model_pricing` | `llm_model_pricing_pkey` | `CREATE UNIQUE INDEX llm_model_pricing_pkey ON public.llm_model_pricing USING btree (id)` |
| `llm_provider_configs` | `llm_provider_configs_pkey` | `CREATE UNIQUE INDEX llm_provider_configs_pkey ON public.llm_provider_configs USING btree (id)` |
| `llm_provider_configs` | `llm_provider_configs_workspace_id_provider_key` | `CREATE UNIQUE INDEX llm_provider_configs_workspace_id_provider_key ON public.llm_provider_configs USING btree (workspace_id, provider)` |
| `llm_usage_events` | `idx_llm_usage_events_request_id` | `CREATE UNIQUE INDEX idx_llm_usage_events_request_id ON public.llm_usage_events USING btree (workspace_id, request_id) WHERE (request_id IS NOT NULL)` |
| `llm_usage_events` | `idx_llm_usage_events_source` | `CREATE INDEX idx_llm_usage_events_source ON public.llm_usage_events USING btree (source, created_at DESC)` |
| `llm_usage_events` | `idx_llm_usage_events_workspace_created` | `CREATE INDEX idx_llm_usage_events_workspace_created ON public.llm_usage_events USING btree (workspace_id, created_at DESC)` |
| `llm_usage_events` | `idx_llm_usage_events_workspace_model` | `CREATE INDEX idx_llm_usage_events_workspace_model ON public.llm_usage_events USING btree (workspace_id, model)` |
| `llm_usage_events` | `idx_llm_usage_events_workspace_occurred` | `CREATE INDEX idx_llm_usage_events_workspace_occurred ON public.llm_usage_events USING btree (workspace_id, occurred_at DESC)` |
| `llm_usage_events` | `idx_llm_usage_events_workspace_source` | `CREATE INDEX idx_llm_usage_events_workspace_source ON public.llm_usage_events USING btree (workspace_id, source)` |
| `llm_usage_events` | `llm_usage_events_pkey` | `CREATE UNIQUE INDEX llm_usage_events_pkey ON public.llm_usage_events USING btree (id)` |
| `llm_usage_events` | `llm_usage_ws_model_idx` | `CREATE INDEX llm_usage_ws_model_idx ON public.llm_usage_events USING btree (workspace_id, model, created_at DESC)` |
| `llm_usage_events` | `llm_usage_ws_source_idx` | `CREATE INDEX llm_usage_ws_source_idx ON public.llm_usage_events USING btree (workspace_id, source, created_at DESC)` |
| `llm_usage_events` | `llm_usage_ws_time_idx` | `CREATE INDEX llm_usage_ws_time_idx ON public.llm_usage_events USING btree (workspace_id, created_at DESC)` |
| `message_click_events` | `message_click_events_message_idx` | `CREATE INDEX message_click_events_message_idx ON public.message_click_events USING btree (message_id)` |
| `message_click_events` | `message_click_events_pkey` | `CREATE UNIQUE INDEX message_click_events_pkey ON public.message_click_events USING btree (id)` |
| `message_click_events` | `message_click_events_workspace_idx` | `CREATE INDEX message_click_events_workspace_idx ON public.message_click_events USING btree (workspace_id)` |
| `message_drafts` | `idx_message_drafts_conversation_status` | `CREATE INDEX idx_message_drafts_conversation_status ON public.message_drafts USING btree (conversation_id, status, proposed_at DESC)` |
| `message_drafts` | `idx_message_drafts_workspace_created` | `CREATE INDEX idx_message_drafts_workspace_created ON public.message_drafts USING btree (workspace_id, proposed_at DESC)` |
| `message_drafts` | `idx_message_drafts_workspace_idempotency` | `CREATE UNIQUE INDEX idx_message_drafts_workspace_idempotency ON public.message_drafts USING btree (workspace_id, idempotency_key) WHERE (idempotency_key IS NOT NULL)` |
| `message_drafts` | `idx_message_drafts_workspace_inbound` | `CREATE INDEX idx_message_drafts_workspace_inbound ON public.message_drafts USING btree (workspace_id, inbound_message_id)` |
| `message_drafts` | `message_drafts_pkey` | `CREATE UNIQUE INDEX message_drafts_pkey ON public.message_drafts USING btree (id)` |
| `message_events` | `idx_message_events_message` | `CREATE INDEX idx_message_events_message ON public.message_events USING btree (message_id, created_at DESC)` |
| `message_events` | `message_events_pkey` | `CREATE UNIQUE INDEX message_events_pkey ON public.message_events USING btree (id)` |
| `message_events` | `message_events_workspace_id_provider_event_id_key` | `CREATE UNIQUE INDEX message_events_workspace_id_provider_event_id_key ON public.message_events USING btree (workspace_id, provider_event_id)` |
| `messages` | `idx_messages_conversation_created` | `CREATE INDEX idx_messages_conversation_created ON public.messages USING btree (conversation_id, created_at DESC)` |
| `messages` | `idx_messages_created_at` | `CREATE INDEX idx_messages_created_at ON public.messages USING btree (workspace_id, created_at)` |
| `messages` | `idx_messages_created_by` | `CREATE INDEX idx_messages_created_by ON public.messages USING btree (workspace_id, created_by) WHERE (created_by IS NOT NULL)` |
| `messages` | `idx_messages_search_vector` | `CREATE INDEX idx_messages_search_vector ON public.messages USING gin (search_vector)` |
| `messages` | `idx_messages_trace_id` | `CREATE INDEX idx_messages_trace_id ON public.messages USING btree (trace_id) WHERE (trace_id IS NOT NULL)` |
| `messages` | `idx_messages_workspace_status` | `CREATE INDEX idx_messages_workspace_status ON public.messages USING btree (workspace_id, status, created_at DESC)` |
| `messages` | `messages_media_sha256_idx` | `CREATE INDEX messages_media_sha256_idx ON public.messages USING btree (workspace_id, media_sha256) WHERE (media_sha256 IS NOT NULL)` |
| `messages` | `messages_pkey` | `CREATE UNIQUE INDEX messages_pkey ON public.messages USING btree (id)` |
| `messages` | `messages_widget_client_message_key` | `CREATE UNIQUE INDEX messages_widget_client_message_key ON public.messages USING btree (workspace_id, conversation_id, channel_id, client_message_id) WHERE ((client_message_id IS NOT NULL) AND (provider_message_id ~~ 'website_widget:%'::text))` |
| `messages` | `messages_workspace_id_client_message_id_key` | `CREATE UNIQUE INDEX messages_workspace_id_client_message_id_key ON public.messages USING btree (workspace_id, client_message_id)` |
| `messages` | `messages_workspace_id_provider_message_id_key` | `CREATE UNIQUE INDEX messages_workspace_id_provider_message_id_key ON public.messages USING btree (workspace_id, provider_message_id)` |
| `messaging_events` | `idx_messaging_events_created_at` | `CREATE INDEX idx_messaging_events_created_at ON public.messaging_events USING btree (created_at)` |
| `messaging_events` | `idx_messaging_events_entity` | `CREATE INDEX idx_messaging_events_entity ON public.messaging_events USING btree (entity_type, entity_id)` |
| `messaging_events` | `idx_messaging_events_event_type` | `CREATE INDEX idx_messaging_events_event_type ON public.messaging_events USING btree (event_type)` |
| `messaging_events` | `idx_messaging_events_trace_id` | `CREATE INDEX idx_messaging_events_trace_id ON public.messaging_events USING btree (trace_id) WHERE (trace_id IS NOT NULL)` |
| `messaging_events` | `idx_messaging_events_workspace_campaign` | `CREATE INDEX idx_messaging_events_workspace_campaign ON public.messaging_events USING btree (workspace_id, campaign_id) WHERE (campaign_id IS NOT NULL)` |
| `messaging_events` | `idx_messaging_events_workspace_direction` | `CREATE INDEX idx_messaging_events_workspace_direction ON public.messaging_events USING btree (workspace_id, direction)` |
| `messaging_events` | `idx_messaging_events_workspace_event_type` | `CREATE INDEX idx_messaging_events_workspace_event_type ON public.messaging_events USING btree (workspace_id, event_type)` |
| `messaging_events` | `idx_messaging_events_workspace_id` | `CREATE INDEX idx_messaging_events_workspace_id ON public.messaging_events USING btree (workspace_id)` |
| `messaging_events` | `idx_messaging_events_workspace_occurred` | `CREATE INDEX idx_messaging_events_workspace_occurred ON public.messaging_events USING btree (workspace_id, occurred_at DESC)` |
| `messaging_events` | `messaging_events_pkey` | `CREATE UNIQUE INDEX messaging_events_pkey ON public.messaging_events USING btree (id)` |
| `onboarding_events` | `idx_onboarding_events_step` | `CREATE INDEX idx_onboarding_events_step ON public.onboarding_events USING btree (workspace_id, step_name)` |
| `onboarding_events` | `idx_onboarding_events_workspace_user` | `CREATE INDEX idx_onboarding_events_workspace_user ON public.onboarding_events USING btree (workspace_id, user_id, completed_at DESC)` |
| `onboarding_events` | `onboarding_events_pkey` | `CREATE UNIQUE INDEX onboarding_events_pkey ON public.onboarding_events USING btree (id)` |
| `outbox_jobs` | `idx_outbox_jobs_channel_id` | `CREATE INDEX idx_outbox_jobs_channel_id ON public.outbox_jobs USING btree (channel_id) WHERE (channel_id IS NOT NULL)` |
| `outbox_jobs` | `idx_outbox_jobs_retry_after` | `CREATE INDEX idx_outbox_jobs_retry_after ON public.outbox_jobs USING btree (retry_after) WHERE (retry_after IS NOT NULL)` |
| `outbox_jobs` | `idx_outbox_jobs_status_schedule` | `CREATE INDEX idx_outbox_jobs_status_schedule ON public.outbox_jobs USING btree (status, scheduled_at, priority)` |
| `outbox_jobs` | `idx_outbox_jobs_trace_id` | `CREATE INDEX idx_outbox_jobs_trace_id ON public.outbox_jobs USING btree (trace_id) WHERE (trace_id IS NOT NULL)` |
| `outbox_jobs` | `outbox_jobs_pkey` | `CREATE UNIQUE INDEX outbox_jobs_pkey ON public.outbox_jobs USING btree (id)` |
| `outbox_jobs` | `outbox_jobs_workspace_id_dedupe_key_key` | `CREATE UNIQUE INDEX outbox_jobs_workspace_id_dedupe_key_key ON public.outbox_jobs USING btree (workspace_id, dedupe_key)` |
| `phone_number_routing` | `idx_phone_number_routing_phone_id` | `CREATE INDEX idx_phone_number_routing_phone_id ON public.phone_number_routing USING btree (phone_number_id) WHERE (is_active = true)` |
| `phone_number_routing` | `phone_number_routing_phone_number_id_key` | `CREATE UNIQUE INDEX phone_number_routing_phone_number_id_key ON public.phone_number_routing USING btree (phone_number_id)` |
| `phone_number_routing` | `phone_number_routing_pkey` | `CREATE UNIQUE INDEX phone_number_routing_pkey ON public.phone_number_routing USING btree (id)` |
| `responder_runs` | `idx_responder_runs_agent_execution` | `CREATE INDEX idx_responder_runs_agent_execution ON public.responder_runs USING btree (agent_execution_id) WHERE (agent_execution_id IS NOT NULL)` |
| `responder_runs` | `idx_responder_runs_blocked_reasons_gin` | `CREATE INDEX idx_responder_runs_blocked_reasons_gin ON public.responder_runs USING gin (blocked_reasons)` |
| `responder_runs` | `idx_responder_runs_safety_reasons_gin` | `CREATE INDEX idx_responder_runs_safety_reasons_gin ON public.responder_runs USING gin (safety_reasons)` |
| `responder_runs` | `idx_responder_runs_workspace_draft_unique` | `CREATE UNIQUE INDEX idx_responder_runs_workspace_draft_unique ON public.responder_runs USING btree (workspace_id, draft_id) WHERE (draft_id IS NOT NULL)` |
| `responder_runs` | `idx_responder_runs_workspace_inbound` | `CREATE INDEX idx_responder_runs_workspace_inbound ON public.responder_runs USING btree (workspace_id, inbound_message_id)` |
| `responder_runs` | `idx_responder_runs_workspace_outbound` | `CREATE INDEX idx_responder_runs_workspace_outbound ON public.responder_runs USING btree (workspace_id, outbound_message_id) WHERE (outbound_message_id IS NOT NULL)` |
| `responder_runs` | `idx_responder_runs_workspace_review` | `CREATE INDEX idx_responder_runs_workspace_review ON public.responder_runs USING btree (workspace_id, review_outcome, reviewed_at DESC)` |
| `responder_runs` | `idx_responder_runs_workspace_route` | `CREATE INDEX idx_responder_runs_workspace_route ON public.responder_runs USING btree (workspace_id, route, started_at DESC) WHERE (route IS NOT NULL)` |
| `responder_runs` | `idx_responder_runs_workspace_started` | `CREATE INDEX idx_responder_runs_workspace_started ON public.responder_runs USING btree (workspace_id, started_at DESC)` |
| `responder_runs` | `responder_runs_pkey` | `CREATE UNIQUE INDEX responder_runs_pkey ON public.responder_runs USING btree (id)` |
| `responder_runs` | `responder_runs_workspace_id_idempotency_key_key` | `CREATE UNIQUE INDEX responder_runs_workspace_id_idempotency_key_key ON public.responder_runs USING btree (workspace_id, idempotency_key)` |
| `saved_replies` | `saved_replies_pkey` | `CREATE UNIQUE INDEX saved_replies_pkey ON public.saved_replies USING btree (id)` |
| `saved_replies` | `saved_replies_workspace_id_idx` | `CREATE INDEX saved_replies_workspace_id_idx ON public.saved_replies USING btree (workspace_id)` |
| `saved_replies` | `saved_replies_workspace_shortcut_idx` | `CREATE UNIQUE INDEX saved_replies_workspace_shortcut_idx ON public.saved_replies USING btree (workspace_id, shortcut) WHERE (shortcut IS NOT NULL)` |
| `sla_policies` | `sla_policies_one_default_idx` | `CREATE UNIQUE INDEX sla_policies_one_default_idx ON public.sla_policies USING btree (workspace_id) WHERE (is_default = true)` |
| `sla_policies` | `sla_policies_pkey` | `CREATE UNIQUE INDEX sla_policies_pkey ON public.sla_policies USING btree (id)` |
| `sla_policies` | `sla_policies_workspace_id_idx` | `CREATE INDEX sla_policies_workspace_id_idx ON public.sla_policies USING btree (workspace_id)` |
| `tags` | `tags_pkey` | `CREATE UNIQUE INDEX tags_pkey ON public.tags USING btree (id)` |
| `tags` | `tags_workspace_id_label_key` | `CREATE UNIQUE INDEX tags_workspace_id_label_key ON public.tags USING btree (workspace_id, label)` |
| `templates` | `idx_templates_workspace_status` | `CREATE INDEX idx_templates_workspace_status ON public.templates USING btree (workspace_id, status)` |
| `templates` | `templates_pkey` | `CREATE UNIQUE INDEX templates_pkey ON public.templates USING btree (id)` |
| `templates` | `templates_workspace_id_name_locale_key` | `CREATE UNIQUE INDEX templates_workspace_id_name_locale_key ON public.templates USING btree (workspace_id, name, locale)` |
| `templates` | `templates_workspace_order_idx` | `CREATE INDEX templates_workspace_order_idx ON public.templates USING btree (workspace_id, workspace_hidden, workspace_display_order, locale, category)` |
| `usage_stats` | `idx_usage_stats_workspace_period` | `CREATE INDEX idx_usage_stats_workspace_period ON public.usage_stats USING btree (workspace_id, period DESC)` |
| `usage_stats` | `usage_stats_pkey` | `CREATE UNIQUE INDEX usage_stats_pkey ON public.usage_stats USING btree (id)` |
| `usage_stats` | `usage_stats_workspace_id_period_metric_key` | `CREATE UNIQUE INDEX usage_stats_workspace_id_period_metric_key ON public.usage_stats USING btree (workspace_id, period, metric)` |
| `webhook_domain_events` | `webhook_domain_events_family_severity_idx` | `CREATE INDEX webhook_domain_events_family_severity_idx ON public.webhook_domain_events USING btree (workspace_id, event_family, severity)` |
| `webhook_domain_events` | `webhook_domain_events_pkey` | `CREATE UNIQUE INDEX webhook_domain_events_pkey ON public.webhook_domain_events USING btree (id)` |
| `webhook_domain_events` | `webhook_domain_events_replay_uidx` | `CREATE UNIQUE INDEX webhook_domain_events_replay_uidx ON public.webhook_domain_events USING btree (webhook_event_id, field_name, COALESCE(entity_id, ''::text))` |
| `webhook_domain_events` | `webhook_domain_events_workspace_occurred_idx` | `CREATE INDEX webhook_domain_events_workspace_occurred_idx ON public.webhook_domain_events USING btree (workspace_id, occurred_at DESC)` |
| `webhook_events` | `idx_webhook_events_payload_gin` | `CREATE INDEX idx_webhook_events_payload_gin ON public.webhook_events USING gin (payload)` |
| `webhook_events` | `idx_webhook_events_status_received` | `CREATE INDEX idx_webhook_events_status_received ON public.webhook_events USING btree (processing_status, received_at)` |
| `webhook_events` | `idx_webhook_events_trace_id` | `CREATE INDEX idx_webhook_events_trace_id ON public.webhook_events USING btree (trace_id) WHERE (trace_id IS NOT NULL)` |
| `webhook_events` | `idx_webhook_events_workspace_received` | `CREATE INDEX idx_webhook_events_workspace_received ON public.webhook_events USING btree (workspace_id, received_at DESC)` |
| `webhook_events` | `webhook_events_dedupe_key_key` | `CREATE UNIQUE INDEX webhook_events_dedupe_key_key ON public.webhook_events USING btree (dedupe_key)` |
| `webhook_events` | `webhook_events_pkey` | `CREATE UNIQUE INDEX webhook_events_pkey ON public.webhook_events USING btree (id)` |
| `webhook_events` | `webhook_events_source_delivery_id_key` | `CREATE UNIQUE INDEX webhook_events_source_delivery_id_key ON public.webhook_events USING btree (source, delivery_id)` |
| `website_widget_channels` | `website_widget_channels_channel_id_key` | `CREATE UNIQUE INDEX website_widget_channels_channel_id_key ON public.website_widget_channels USING btree (channel_id)` |
| `website_widget_channels` | `website_widget_channels_enabled_idx` | `CREATE INDEX website_widget_channels_enabled_idx ON public.website_widget_channels USING btree (workspace_id, is_enabled)` |
| `website_widget_channels` | `website_widget_channels_pkey` | `CREATE UNIQUE INDEX website_widget_channels_pkey ON public.website_widget_channels USING btree (id)` |
| `website_widget_channels` | `website_widget_channels_slug_key` | `CREATE UNIQUE INDEX website_widget_channels_slug_key ON public.website_widget_channels USING btree (slug)` |
| `website_widget_channels` | `website_widget_channels_workspace_idx` | `CREATE INDEX website_widget_channels_workspace_idx ON public.website_widget_channels USING btree (workspace_id)` |
| `website_widget_sessions` | `website_widget_sessions_conversation_idx` | `CREATE INDEX website_widget_sessions_conversation_idx ON public.website_widget_sessions USING btree (workspace_id, conversation_id) WHERE (conversation_id IS NOT NULL)` |
| `website_widget_sessions` | `website_widget_sessions_pkey` | `CREATE UNIQUE INDEX website_widget_sessions_pkey ON public.website_widget_sessions USING btree (id)` |
| `website_widget_sessions` | `website_widget_sessions_token_hash_key` | `CREATE UNIQUE INDEX website_widget_sessions_token_hash_key ON public.website_widget_sessions USING btree (session_token_hash)` |
| `website_widget_sessions` | `website_widget_sessions_workspace_channel_idx` | `CREATE INDEX website_widget_sessions_workspace_channel_idx ON public.website_widget_sessions USING btree (workspace_id, channel_id, last_seen_at DESC)` |
| `website_widget_visitors` | `website_widget_visitors_anonymous_identity_key` | `CREATE UNIQUE INDEX website_widget_visitors_anonymous_identity_key ON public.website_widget_visitors USING btree (workspace_id, channel_id, anonymous_id) WHERE (anonymous_id IS NOT NULL)` |
| `website_widget_visitors` | `website_widget_visitors_contact_idx` | `CREATE INDEX website_widget_visitors_contact_idx ON public.website_widget_visitors USING btree (workspace_id, channel_id, contact_id) WHERE (contact_id IS NOT NULL)` |
| `website_widget_visitors` | `website_widget_visitors_external_id_key` | `CREATE UNIQUE INDEX website_widget_visitors_external_id_key ON public.website_widget_visitors USING btree (workspace_id, channel_id, external_visitor_id) WHERE (external_visitor_id IS NOT NULL)` |
| `website_widget_visitors` | `website_widget_visitors_id_workspace_channel_key` | `CREATE UNIQUE INDEX website_widget_visitors_id_workspace_channel_key ON public.website_widget_visitors USING btree (id, workspace_id, channel_id)` |
| `website_widget_visitors` | `website_widget_visitors_pkey` | `CREATE UNIQUE INDEX website_widget_visitors_pkey ON public.website_widget_visitors USING btree (id)` |
| `website_widget_visitors` | `website_widget_visitors_verified_identity_key` | `CREATE UNIQUE INDEX website_widget_visitors_verified_identity_key ON public.website_widget_visitors USING btree (workspace_id, channel_id, verified_external_id) WHERE (verified_external_id IS NOT NULL)` |
| `website_widget_visitors` | `website_widget_visitors_workspace_channel_idx` | `CREATE INDEX website_widget_visitors_workspace_channel_idx ON public.website_widget_visitors USING btree (workspace_id, channel_id, last_seen_at DESC)` |
| `whatsapp_flow_events` | `whatsapp_flow_events_event_key_idx` | `CREATE UNIQUE INDEX whatsapp_flow_events_event_key_idx ON public.whatsapp_flow_events USING btree (workspace_id, event_key)` |
| `whatsapp_flow_events` | `whatsapp_flow_events_pkey` | `CREATE UNIQUE INDEX whatsapp_flow_events_pkey ON public.whatsapp_flow_events USING btree (id)` |
| `whatsapp_flow_events` | `whatsapp_flow_events_provider_event_idx` | `CREATE UNIQUE INDEX whatsapp_flow_events_provider_event_idx ON public.whatsapp_flow_events USING btree (workspace_id, provider_event_id) WHERE (provider_event_id IS NOT NULL)` |
| `whatsapp_flow_events` | `whatsapp_flow_events_workspace_contact_idx` | `CREATE INDEX whatsapp_flow_events_workspace_contact_idx ON public.whatsapp_flow_events USING btree (workspace_id, contact_id, created_at DESC)` |
| `whatsapp_flow_events` | `whatsapp_flow_events_workspace_event_message_idx` | `CREATE INDEX whatsapp_flow_events_workspace_event_message_idx ON public.whatsapp_flow_events USING btree (workspace_id, event_type, message_id, created_at DESC) WHERE (message_id IS NOT NULL)` |
| `whatsapp_flow_events` | `whatsapp_flow_events_workspace_flow_idx` | `CREATE INDEX whatsapp_flow_events_workspace_flow_idx ON public.whatsapp_flow_events USING btree (workspace_id, flow_id, created_at DESC)` |
| `whatsapp_flow_events` | `whatsapp_flow_events_workspace_meta_flow_idx` | `CREATE INDEX whatsapp_flow_events_workspace_meta_flow_idx ON public.whatsapp_flow_events USING btree (workspace_id, meta_flow_id, created_at DESC) WHERE (meta_flow_id IS NOT NULL)` |
| `whatsapp_flows` | `whatsapp_flows_pkey` | `CREATE UNIQUE INDEX whatsapp_flows_pkey ON public.whatsapp_flows USING btree (id)` |
| `whatsapp_flows` | `whatsapp_flows_workspace_channel_idx` | `CREATE INDEX whatsapp_flows_workspace_channel_idx ON public.whatsapp_flows USING btree (workspace_id, channel_id) WHERE (channel_id IS NOT NULL)` |
| `whatsapp_flows` | `whatsapp_flows_workspace_meta_flow_id_idx` | `CREATE UNIQUE INDEX whatsapp_flows_workspace_meta_flow_id_idx ON public.whatsapp_flows USING btree (workspace_id, meta_flow_id) WHERE (meta_flow_id IS NOT NULL)` |
| `whatsapp_flows` | `whatsapp_flows_workspace_slug_idx` | `CREATE UNIQUE INDEX whatsapp_flows_workspace_slug_idx ON public.whatsapp_flows USING btree (workspace_id, slug)` |
| `whatsapp_flows` | `whatsapp_flows_workspace_status_idx` | `CREATE INDEX whatsapp_flows_workspace_status_idx ON public.whatsapp_flows USING btree (workspace_id, local_status, meta_status)` |
| `whatsapp_provider_accounts` | `whatsapp_provider_accounts_default_one_idx` | `CREATE UNIQUE INDEX whatsapp_provider_accounts_default_one_idx ON public.whatsapp_provider_accounts USING btree (workspace_id, provider) WHERE is_default` |
| `whatsapp_provider_accounts` | `whatsapp_provider_accounts_pkey` | `CREATE UNIQUE INDEX whatsapp_provider_accounts_pkey ON public.whatsapp_provider_accounts USING btree (id)` |
| `whatsapp_provider_accounts` | `whatsapp_provider_accounts_workspace_active_idx` | `CREATE INDEX whatsapp_provider_accounts_workspace_active_idx ON public.whatsapp_provider_accounts USING btree (workspace_id, provider, is_active)` |
| `whatsapp_provider_accounts` | `whatsapp_provider_accounts_workspace_provider_waba_idx` | `CREATE UNIQUE INDEX whatsapp_provider_accounts_workspace_provider_waba_idx ON public.whatsapp_provider_accounts USING btree (workspace_id, provider, waba_id)` |
| `workspace_invites` | `idx_workspace_invites_email_provider_id` | `CREATE INDEX idx_workspace_invites_email_provider_id ON public.workspace_invites USING btree (email_provider_id) WHERE (email_provider_id IS NOT NULL)` |
| `workspace_invites` | `idx_workspace_invites_pending_email` | `CREATE UNIQUE INDEX idx_workspace_invites_pending_email ON public.workspace_invites USING btree (workspace_id, lower(email)) WHERE (status = 'pending'::text)` |
| `workspace_invites` | `idx_workspace_invites_workspace_status` | `CREATE INDEX idx_workspace_invites_workspace_status ON public.workspace_invites USING btree (workspace_id, status, created_at DESC)` |
| `workspace_invites` | `workspace_invites_pkey` | `CREATE UNIQUE INDEX workspace_invites_pkey ON public.workspace_invites USING btree (id)` |
| `workspace_knowledge_entries` | `idx_knowledge_entries_search` | `CREATE INDEX idx_knowledge_entries_search ON public.workspace_knowledge_entries USING gin (to_tsvector('simple'::regconfig, ((COALESCE(title, ''::text) \|\| ' '::text) \|\| COALESCE(body, ''::text))))` |
| `workspace_knowledge_entries` | `idx_knowledge_entries_workspace` | `CREATE INDEX idx_knowledge_entries_workspace ON public.workspace_knowledge_entries USING btree (workspace_id)` |
| `workspace_knowledge_entries` | `wke_elevenlabs_doc_id_idx` | `CREATE INDEX wke_elevenlabs_doc_id_idx ON public.workspace_knowledge_entries USING btree (elevenlabs_document_id)` |
| `workspace_knowledge_entries` | `workspace_knowledge_entries_pkey` | `CREATE UNIQUE INDEX workspace_knowledge_entries_pkey ON public.workspace_knowledge_entries USING btree (id)` |
| `workspace_members` | `idx_workspace_members_user` | `CREATE INDEX idx_workspace_members_user ON public.workspace_members USING btree (user_id)` |
| `workspace_members` | `workspace_members_pkey` | `CREATE UNIQUE INDEX workspace_members_pkey ON public.workspace_members USING btree (workspace_id, user_id)` |
| `workspaces` | `workspaces_pkey` | `CREATE UNIQUE INDEX workspaces_pkey ON public.workspaces USING btree (id)` |
| `workspaces` | `workspaces_slug_key` | `CREATE UNIQUE INDEX workspaces_slug_key ON public.workspaces USING btree (slug)` |

## Triggers

| table | trigger | timing | event | statement |
|---|---|---|---|---|
| `account_alerts` | `trg_account_alerts_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `agent_ab_tests` | `agent_ab_tests_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION handle_updated_at()` |
| `ai_agent_executions` | `trg_ai_agent_executions_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION update_ai_agent_executions_updated_at()` |
| `ai_agents` | `ai_agents_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION handle_updated_at()` |
| `campaign_recipient_client_contexts` | `trg_campaign_recipient_client_contexts_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `campaign_recipients` | `trg_campaign_recipients_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `campaigns` | `trg_campaigns_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `channels` | `trg_channels_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `consent_events` | `trg_consent_events_apply` | AFTER | INSERT | `EXECUTE FUNCTION apply_consent_event()` |
| `contacts` | `trg_contacts_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `conversation_notes` | `conversation_notes_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION handle_updated_at()` |
| `conversation_review_requests` | `conversation_review_requests_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `conversations` | `trg_conversations_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `inbound_webhook_configs` | `inbound_webhook_configs_set_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `journeys` | `trg_journeys_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `message_drafts` | `trg_responder_runs_draft_review` | AFTER | UPDATE | `EXECUTE FUNCTION sync_responder_run_review_from_draft()` |
| `messages` | `messages_search_vector_trigger` | BEFORE | INSERT | `EXECUTE FUNCTION messages_search_vector_update()` |
| `messages` | `messages_search_vector_trigger` | BEFORE | UPDATE | `EXECUTE FUNCTION messages_search_vector_update()` |
| `messages` | `trg_messages_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `outbox_jobs` | `trg_outbox_jobs_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `outbox_jobs` | `trg_responder_runs_outbox_job` | AFTER | INSERT | `EXECUTE FUNCTION sync_responder_run_outbox_from_job()` |
| `outbox_jobs` | `trg_responder_runs_outbox_job` | AFTER | UPDATE | `EXECUTE FUNCTION sync_responder_run_outbox_from_job()` |
| `responder_runs` | `trg_responder_runs_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `templates` | `trg_templates_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `whatsapp_flows` | `trg_whatsapp_flows_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `whatsapp_provider_accounts` | `trg_whatsapp_provider_accounts_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `workspace_invites` | `trg_workspace_invites_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |
| `workspaces` | `trg_workspaces_updated_at` | BEFORE | UPDATE | `EXECUTE FUNCTION app.set_updated_at()` |

## Public functions/RPCs

| function | arguments | result |
|---|---|---|
| `accept_message_draft_for_dispatch` | `p_workspace_id uuid, p_conversation_id uuid, p_draft_id uuid, p_user_id uuid, p_author_label text DEFAULT 'Operator'::text` | `jsonb` |
| `accept_workspace_invite` | `target_invite_id uuid, target_user_id uuid` | `member_role` |
| `apply_consent_event` | `` | `trigger` |
| `citext` | `character` | `citext` |
| `citext` | `boolean` | `citext` |
| `citext` | `inet` | `citext` |
| `citext_cmp` | `citext, citext` | `integer` |
| `citext_eq` | `citext, citext` | `boolean` |
| `citext_ge` | `citext, citext` | `boolean` |
| `citext_gt` | `citext, citext` | `boolean` |
| `citext_hash` | `citext` | `integer` |
| `citext_hash_extended` | `citext, bigint` | `bigint` |
| `citext_larger` | `citext, citext` | `citext` |
| `citext_le` | `citext, citext` | `boolean` |
| `citext_lt` | `citext, citext` | `boolean` |
| `citext_ne` | `citext, citext` | `boolean` |
| `citext_pattern_cmp` | `citext, citext` | `integer` |
| `citext_pattern_ge` | `citext, citext` | `boolean` |
| `citext_pattern_gt` | `citext, citext` | `boolean` |
| `citext_pattern_le` | `citext, citext` | `boolean` |
| `citext_pattern_lt` | `citext, citext` | `boolean` |
| `citext_smaller` | `citext, citext` | `citext` |
| `citextin` | `cstring` | `citext` |
| `citextout` | `citext` | `cstring` |
| `citextrecv` | `internal` | `citext` |
| `citextsend` | `citext` | `bytea` |
| `claim_next_outbox_job` | `p_workspace_id uuid DEFAULT NULL::uuid` | `SETOF outbox_jobs` |
| `custom_jwt_claims` | `event jsonb` | `jsonb` |
| `handle_updated_at` | `` | `trigger` |
| `increment_usage_stat` | `p_workspace_id uuid, p_period date, p_metric text, p_increment bigint DEFAULT 1` | `void` |
| `max` | `citext` | `citext` |
| `messages_search_vector_update` | `` | `trigger` |
| `min` | `citext` | `citext` |
| `regexp_match` | `citext, citext` | `text[]` |
| `regexp_match` | `citext, citext, text` | `text[]` |
| `regexp_matches` | `citext, citext` | `SETOF text[]` |
| `regexp_matches` | `citext, citext, text` | `SETOF text[]` |
| `regexp_replace` | `citext, citext, text` | `text` |
| `regexp_replace` | `citext, citext, text, text` | `text` |
| `regexp_split_to_array` | `citext, citext, text` | `text[]` |
| `regexp_split_to_array` | `citext, citext` | `text[]` |
| `regexp_split_to_table` | `citext, citext, text` | `SETOF text` |
| `regexp_split_to_table` | `citext, citext` | `SETOF text` |
| `release_stuck_outbox_jobs` | `p_max_age interval DEFAULT '00:10:00'::interval` | `TABLE(released_count integer, failed_count integer)` |
| `replace` | `citext, citext, citext` | `text` |
| `rls_auto_enable` | `` | `event_trigger` |
| `sb_read_workspace_secret` | `p_workspace_id uuid, p_secret_kind text` | `text` |
| `sb_resolve_workspace_by_verify_token` | `p_verify_token text` | `uuid` |
| `split_part` | `citext, citext, integer` | `text` |
| `strpos` | `citext, citext` | `integer` |
| `sync_responder_run_outbox_from_job` | `` | `trigger` |
| `sync_responder_run_review_from_draft` | `` | `trigger` |
| `texticlike` | `citext, citext` | `boolean` |
| `texticlike` | `citext, text` | `boolean` |
| `texticnlike` | `citext, text` | `boolean` |
| `texticnlike` | `citext, citext` | `boolean` |
| `texticregexeq` | `citext, citext` | `boolean` |
| `texticregexeq` | `citext, text` | `boolean` |
| `texticregexne` | `citext, citext` | `boolean` |
| `texticregexne` | `citext, text` | `boolean` |
| `translate` | `citext, citext, text` | `text` |
| `update_ai_agent_executions_updated_at` | `` | `trigger` |

## Public enum types

| enum | values |
|---|---|
| `api_key_scope` | `{management,data_read,data_write,webhook}` |
| `campaign_status` | `{draft,scheduled,running,paused,completed,cancelled,failed,archived}` |
| `conversation_status` | `{open,waiting,resolved,archived}` |
| `journey_status` | `{draft,active,paused,archived,published}` |
| `member_role` | `{owner,admin,agent,analyst,developer,viewer,billing,user}` |
| `message_direction` | `{inbound,outbound,system}` |
| `message_status` | `{draft,queued,accepted,sent,delivered,read,failed}` |
| `opt_in_status` | `{subscribed,unsubscribed,pending}` |
| `outbox_job_status` | `{pending,running,completed,failed,cancelled,rate_limited}` |
| `service_window_state` | `{open,template_only}` |
| `tag_tone` | `{neutral,success,warning,danger,accent}` |
| `template_category` | `{marketing,utility,authentication}` |
| `template_status` | `{draft,pending_approval,approved,rejected,paused,disabled}` |
| `webhook_direction` | `{inbound,outbound}` |
| `webhook_processing_status` | `{received,validated,queued,processed,failed,dead_letter}` |

## Unused / low-scan index snapshot

Note: `idx_scan = 0` can be normal for new indexes or rarely-used admin paths. Do not drop anything from this ticket.

| table | index | idx_scan | idx_tup_read |
|---|---|---:|---:|
| `account_alerts` | `account_alerts_pkey` | 0 | 0 |
| `account_alerts` | `account_alerts_workspace_id_dedupe_key_key` | 0 | 0 |
| `account_alerts` | `idx_account_alerts_payload_gin` | 0 | 0 |
| `account_alerts` | `idx_account_alerts_webhook_event` | 0 | 0 |
| `account_alerts` | `idx_account_alerts_workspace_alert_timestamp` | 0 | 0 |
| `agent_ab_tests` | `agent_ab_tests_pkey` | 0 | 0 |
| `agent_ab_tests` | `agent_ab_tests_workspace_agent_active_idx` | 0 | 0 |
| `agent_evaluations` | `agent_evaluations_pkey` | 0 | 0 |
| `agent_evaluations` | `agent_evaluations_workspace_agent_created_idx` | 0 | 0 |
| `ai_agent_executions` | `ai_agent_executions_pkey` | 0 | 0 |
| `ai_agent_executions` | `idx_agent_executions_agent_created` | 0 | 0 |
| `ai_agents` | `ai_agents_pkey` | 0 | 0 |
| `ai_thread_messages` | `ai_thread_messages_pkey` | 0 | 0 |
| `analytics_daily_agent_usage` | `analytics_daily_agent_usage_pkey` | 0 | 0 |
| `analytics_daily_agent_usage` | `idx_adau_workspace_date_agent` | 0 | 0 |
| `analytics_daily_agent_usage` | `idx_adau_workspace_date_range` | 0 | 0 |
| `analytics_daily_message_volume` | `analytics_daily_message_volume_pkey` | 0 | 0 |
| `analytics_daily_message_volume` | `idx_admv_workspace_date` | 0 | 0 |
| `analytics_daily_message_volume` | `idx_admv_workspace_date_range` | 0 | 0 |
| `analytics_daily_token_spend` | `analytics_daily_token_spend_pkey` | 0 | 0 |
| `analytics_daily_token_spend` | `idx_adts_workspace_date_model` | 0 | 0 |
| `analytics_daily_token_spend` | `idx_adts_workspace_date_range` | 0 | 0 |
| `api_keys` | `idx_api_keys_hash_lookup` | 0 | 0 |
| `assignment_rules` | `assignment_rules_pkey` | 0 | 0 |
| `assignment_rules` | `idx_assignment_rules_workspace_active` | 0 | 0 |
| `audit_logs` | `audit_logs_pkey` | 0 | 0 |
| `audit_logs` | `idx_audit_logs_actor` | 0 | 0 |
| `audit_logs` | `idx_audit_logs_trace_id` | 0 | 0 |
| `broadcast_outbox` | `broadcast_outbox_pkey` | 0 | 0 |
| `broadcast_outbox` | `idx_broadcast_outbox_ws_status_campaign` | 0 | 0 |
| `campaign_mm_metrics` | `campaign_mm_metrics_pkey` | 0 | 0 |
| `campaign_recipient_client_contexts` | `campaign_recipient_client_contexts_campaign_contact_uidx` | 0 | 0 |
| `campaign_recipient_client_contexts` | `campaign_recipient_client_contexts_contact_idx` | 0 | 0 |
| `campaign_recipient_client_contexts` | `campaign_recipient_client_contexts_pkey` | 0 | 0 |
| `campaign_recipient_client_contexts` | `campaign_recipient_client_contexts_recipient_uidx` | 0 | 0 |
| `channels` | `channels_provider_account_id_idx` | 0 | 0 |
| `channels` | `channels_workspace_id_phone_number_e164_key` | 0 | 0 |
| `consent_events` | `consent_events_pkey` | 0 | 0 |
| `contact_field_definitions` | `contact_field_definitions_pkey` | 0 | 0 |
| `contact_field_definitions` | `contact_field_definitions_workspace_name_unique` | 0 | 0 |
| `contact_import_jobs` | `contact_import_jobs_pkey` | 0 | 0 |
| `contact_import_jobs` | `idx_contact_import_jobs_status` | 0 | 0 |
| `contact_import_jobs` | `idx_contact_import_jobs_workspace` | 0 | 0 |
| `contact_merge_suggestions` | `contact_merge_suggestions_pending_key` | 0 | 0 |
| `contact_merge_suggestions` | `contact_merge_suggestions_pkey` | 0 | 0 |
| `contact_notes` | `contact_notes_pkey` | 0 | 0 |
| `contacts` | `contacts_last_seen_idx` | 0 | 0 |
| `conversation_notes` | `conversation_notes_pkey` | 0 | 0 |
| `conversation_review_requests` | `conversation_review_requests_pkey` | 0 | 0 |
| `conversation_review_requests` | `conversation_review_requests_workspace_closed_idx` | 0 | 0 |
| `conversations` | `conversations_campaign_unresponded_idx` | 0 | 0 |
| `conversations` | `conversations_pinned_idx` | 0 | 0 |
| `conversations` | `conversations_sla_breached_idx` | 0 | 0 |
| `conversations` | `conversations_sla_deadline_idx` | 0 | 0 |
| `conversations` | `idx_conversations_created_at` | 0 | 0 |
| `inbound_webhook_configs` | `idx_inbound_webhook_configs_enabled` | 0 | 0 |
| `inbound_webhook_configs` | `idx_inbound_webhook_configs_slug` | 0 | 0 |
| `inbound_webhook_configs` | `idx_inbound_webhook_configs_workspace` | 0 | 0 |
| `inbound_webhook_configs` | `idx_inbound_webhook_configs_workspace_slug` | 0 | 0 |
| `inbound_webhook_configs` | `inbound_webhook_configs_pkey` | 0 | 0 |
| `inbound_webhook_runs` | `idx_inbound_webhook_runs_config_created` | 0 | 0 |
| `inbound_webhook_runs` | `idx_inbound_webhook_runs_config_idempotency` | 0 | 0 |
| `inbound_webhook_runs` | `idx_inbound_webhook_runs_workspace_created` | 0 | 0 |
| `inbound_webhook_runs` | `inbound_webhook_runs_pkey` | 0 | 0 |
| `journey_versions` | `journey_versions_journey_id_version_number_key` | 0 | 0 |
| `journey_versions` | `journey_versions_pkey` | 0 | 0 |
| `llm_model_pricing` | `idx_llm_model_pricing_provider_model_eff` | 0 | 0 |
| `llm_model_pricing` | `llm_model_pricing_pkey` | 0 | 0 |
| `llm_provider_configs` | `llm_provider_configs_pkey` | 0 | 0 |
| `llm_usage_events` | `idx_llm_usage_events_request_id` | 0 | 0 |
| `llm_usage_events` | `idx_llm_usage_events_source` | 0 | 0 |
| `llm_usage_events` | `idx_llm_usage_events_workspace_created` | 0 | 0 |
| `llm_usage_events` | `idx_llm_usage_events_workspace_model` | 0 | 0 |
| `llm_usage_events` | `idx_llm_usage_events_workspace_occurred` | 0 | 0 |
| `llm_usage_events` | `idx_llm_usage_events_workspace_source` | 0 | 0 |
| `llm_usage_events` | `llm_usage_events_pkey` | 0 | 0 |
| `llm_usage_events` | `llm_usage_ws_source_idx` | 0 | 0 |
| `llm_usage_events` | `llm_usage_ws_time_idx` | 0 | 0 |
| `message_click_events` | `message_click_events_pkey` | 0 | 0 |
| `message_drafts` | `idx_message_drafts_workspace_idempotency` | 0 | 0 |
| `message_drafts` | `message_drafts_pkey` | 0 | 0 |
| `message_events` | `message_events_pkey` | 0 | 0 |
| `messages` | `idx_messages_created_by` | 0 | 0 |
| `messages` | `idx_messages_trace_id` | 0 | 0 |
| `messages` | `messages_media_sha256_idx` | 0 | 0 |
| `messages` | `messages_widget_client_message_key` | 0 | 0 |
| `messaging_events` | `idx_messaging_events_event_type` | 0 | 0 |
| `messaging_events` | `idx_messaging_events_trace_id` | 0 | 0 |
| `messaging_events` | `idx_messaging_events_workspace_campaign` | 0 | 0 |
| `messaging_events` | `idx_messaging_events_workspace_direction` | 0 | 0 |
| `messaging_events` | `idx_messaging_events_workspace_id` | 0 | 0 |
| `messaging_events` | `idx_messaging_events_workspace_occurred` | 0 | 0 |
| `messaging_events` | `messaging_events_pkey` | 0 | 0 |
| `onboarding_events` | `onboarding_events_pkey` | 0 | 0 |
| `outbox_jobs` | `idx_outbox_jobs_retry_after` | 0 | 0 |
| `outbox_jobs` | `idx_outbox_jobs_trace_id` | 0 | 0 |
| `phone_number_routing` | `idx_phone_number_routing_phone_id` | 0 | 0 |
| `phone_number_routing` | `phone_number_routing_pkey` | 0 | 0 |
| `responder_runs` | `idx_responder_runs_agent_execution` | 0 | 0 |
| `responder_runs` | `idx_responder_runs_blocked_reasons_gin` | 0 | 0 |
| `responder_runs` | `idx_responder_runs_safety_reasons_gin` | 0 | 0 |
| `responder_runs` | `idx_responder_runs_workspace_draft_unique` | 0 | 0 |
| `responder_runs` | `idx_responder_runs_workspace_route` | 0 | 0 |
| `responder_runs` | `idx_responder_runs_workspace_started` | 0 | 0 |
| `responder_runs` | `responder_runs_pkey` | 0 | 0 |
| `responder_runs` | `responder_runs_workspace_id_idempotency_key_key` | 0 | 0 |
| `saved_replies` | `saved_replies_pkey` | 0 | 0 |
| `saved_replies` | `saved_replies_workspace_shortcut_idx` | 0 | 0 |
| `sla_policies` | `sla_policies_one_default_idx` | 0 | 0 |
| `sla_policies` | `sla_policies_pkey` | 0 | 0 |
| `sla_policies` | `sla_policies_workspace_id_idx` | 0 | 0 |
| `usage_stats` | `idx_usage_stats_workspace_period` | 0 | 0 |
| `usage_stats` | `usage_stats_pkey` | 0 | 0 |
| `usage_stats` | `usage_stats_workspace_id_period_metric_key` | 0 | 0 |
| `webhook_domain_events` | `webhook_domain_events_pkey` | 0 | 0 |
| `webhook_domain_events` | `webhook_domain_events_workspace_occurred_idx` | 0 | 0 |
| `webhook_events` | `idx_webhook_events_payload_gin` | 0 | 0 |
| `webhook_events` | `idx_webhook_events_trace_id` | 0 | 0 |
| `webhook_events` | `webhook_events_source_delivery_id_key` | 0 | 0 |
| `website_widget_channels` | `website_widget_channels_channel_id_key` | 0 | 0 |
| `website_widget_channels` | `website_widget_channels_pkey` | 0 | 0 |
| `website_widget_channels` | `website_widget_channels_slug_key` | 0 | 0 |
| `website_widget_channels` | `website_widget_channels_workspace_idx` | 0 | 0 |
| `website_widget_sessions` | `website_widget_sessions_conversation_idx` | 0 | 0 |
| `website_widget_sessions` | `website_widget_sessions_pkey` | 0 | 0 |
| `website_widget_sessions` | `website_widget_sessions_token_hash_key` | 0 | 0 |
| `website_widget_sessions` | `website_widget_sessions_workspace_channel_idx` | 0 | 0 |
| `website_widget_visitors` | `website_widget_visitors_anonymous_identity_key` | 0 | 0 |
| `website_widget_visitors` | `website_widget_visitors_contact_idx` | 0 | 0 |
| `website_widget_visitors` | `website_widget_visitors_external_id_key` | 0 | 0 |
| `website_widget_visitors` | `website_widget_visitors_id_workspace_channel_key` | 0 | 0 |
| `website_widget_visitors` | `website_widget_visitors_pkey` | 0 | 0 |
| `website_widget_visitors` | `website_widget_visitors_verified_identity_key` | 0 | 0 |
| `website_widget_visitors` | `website_widget_visitors_workspace_channel_idx` | 0 | 0 |
| `whatsapp_flow_events` | `whatsapp_flow_events_pkey` | 0 | 0 |
| `whatsapp_flow_events` | `whatsapp_flow_events_provider_event_idx` | 0 | 0 |
| `whatsapp_flow_events` | `whatsapp_flow_events_workspace_flow_idx` | 0 | 0 |
| `whatsapp_flow_events` | `whatsapp_flow_events_workspace_meta_flow_idx` | 0 | 0 |
| `whatsapp_flows` | `whatsapp_flows_pkey` | 0 | 0 |
| `whatsapp_flows` | `whatsapp_flows_workspace_channel_idx` | 0 | 0 |
| `whatsapp_flows` | `whatsapp_flows_workspace_meta_flow_id_idx` | 0 | 0 |
| `workspace_invites` | `idx_workspace_invites_email_provider_id` | 0 | 0 |
| `workspace_invites` | `workspace_invites_pkey` | 0 | 0 |
| `workspace_knowledge_entries` | `idx_knowledge_entries_search` | 0 | 0 |
| `workspace_knowledge_entries` | `idx_knowledge_entries_workspace` | 0 | 0 |
| `workspace_knowledge_entries` | `wke_elevenlabs_doc_id_idx` | 0 | 0 |
| `workspace_knowledge_entries` | `workspace_knowledge_entries_pkey` | 0 | 0 |
| `campaign_recipient_client_contexts` | `campaign_recipient_client_contexts_campaign_idx` | 1 | 0 |
| `contacts` | `contacts_workspace_lower_email_idx` | 1 | 14 |
| `responder_runs` | `idx_responder_runs_workspace_review` | 1 | 0 |
| `webhook_domain_events` | `webhook_domain_events_family_severity_idx` | 1 | 0 |
| `webhook_domain_events` | `webhook_domain_events_replay_uidx` | 1 | 0 |
| `account_alerts` | `idx_account_alerts_workspace_channel` | 2 | 0 |
| `app_releases` | `app_releases_released_at_desc_idx` | 2 | 2 |
| `audit_logs` | `idx_audit_logs_action` | 2 | 0 |
| `campaign_recipients` | `idx_campaign_recipients_response_button` | 2 | 254 |
| `consent_events` | `idx_consent_events_event_type_created` | 2 | 38 |
| `conversations` | `conversations_closed_idx` | 2 | 0 |
| `outbox_jobs` | `idx_outbox_jobs_channel_id` | 2 | 0 |
| `whatsapp_flows` | `whatsapp_flows_workspace_slug_idx` | 2 | 1 |
| `ai_agent_executions` | `idx_agent_executions_workspace_created` | 4 | 0 |
| `assignment_rules` | `idx_assignment_rules_workspace_id` | 4 | 0 |
| `channels` | `channels_pkey` | 4 | 4 |
| `channels` | `idx_channels_workspace_active` | 4 | 4 |
| `journey_runs` | `journey_runs_contact_idx` | 4 | 8 |
| `journey_runs` | `journey_runs_workspace_idx` | 4 | 12 |
| `website_widget_channels` | `website_widget_channels_enabled_idx` | 4 | 0 |
| `asset_files` | `asset_files_pkey` | 5 | 21 |
| `whatsapp_provider_accounts` | `whatsapp_provider_accounts_default_one_idx` | 5 | 0 |
| `conversation_attributions` | `conversation_attributions_workspace_source_idx` | 6 | 64 |
| `whatsapp_flow_events` | `whatsapp_flow_events_workspace_contact_idx` | 7 | 14 |
| `whatsapp_provider_accounts` | `whatsapp_provider_accounts_workspace_provider_waba_idx` | 7 | 0 |
| `campaign_mm_metrics` | `campaign_mm_metrics_campaign_id_idx` | 8 | 0 |
| `workspace_invites` | `idx_workspace_invites_pending_email` | 8 | 0 |
| `api_keys` | `api_keys_pkey` | 9 | 9 |
| `api_keys` | `idx_api_keys_key_hash` | 9 | 10 |
| `api_keys` | `idx_api_keys_workspace` | 10 | 52 |
| `contacts` | `idx_contacts_deleted_at` | 10 | 0 |
| `llm_model_pricing` | `idx_llm_model_pricing_model` | 10 | 0 |
| `llm_model_pricing` | `llm_model_pricing_model_key` | 10 | 0 |
| `conversations` | `conversations_workspace_archived_idx` | 12 | 1226 |
| `whatsapp_provider_accounts` | `whatsapp_provider_accounts_pkey` | 12 | 17 |
| `channels` | `channels_id_workspace_provider_idx` | 13 | 13 |
| `asset_files` | `idx_asset_files_workspace` | 14 | 51 |
| `message_click_events` | `message_click_events_workspace_idx` | 15 | 0 |
| `audit_logs` | `idx_audit_logs_resource_type` | 17 | 726133 |
| `llm_provider_configs` | `llm_provider_configs_workspace_id_provider_key` | 18 | 13 |
| `whatsapp_flow_events` | `whatsapp_flow_events_event_key_idx` | 20 | 4 |
| `ai_threads` | `ai_threads_pkey` | 25 | 25 |
| `asset_files` | `idx_asset_files_type` | 29 | 183 |
| `conversation_notes` | `conversation_notes_workspace_conversation_created_idx` | 29 | 14 |
| `contacts` | `idx_contacts_workspace_last_inbound` | 30 | 44 |
| `messages` | `idx_messages_workspace_status` | 32 | 54823 |
| `journey_run_waits` | `journey_run_waits_pkey` | 34 | 34 |
| `journey_run_waits` | `journey_run_waits_contact_idx` | 42 | 0 |
| `workspaces` | `workspaces_pkey` | 45 | 50 |
| `audit_logs` | `idx_audit_logs_workspace_created` | 47 | 51822 |
| `whatsapp_flows` | `whatsapp_flows_workspace_status_idx` | 47 | 39 |
| `journeys` | `journeys_pkey` | 48 | 50 |
| `contact_notes` | `idx_contact_notes_workspace` | 66 | 2145 |
| `audit_logs` | `idx_audit_logs_created_at` | 69 | 69943 |
| `messaging_events` | `idx_messaging_events_workspace_event_type` | 83 | 1982 |
| `app_releases` | `app_releases_pkey` | 86 | 86 |
| `ai_agents` | `ai_agents_workspace_id_idx` | 92 | 189 |
| `contacts` | `idx_contacts_workspace_status` | 92 | 1484234 |
| `conversations` | `conversations_workspace_campaign_idx` | 92 | 0 |
| `llm_usage_events` | `llm_usage_ws_model_idx` | 100 | 138 |
| `journey_versions` | `journey_versions_journey_id_idx` | 104 | 102 |
| `conversations` | `idx_conversations_workspace_status` | 113 | 209363 |
| `messaging_events` | `idx_messaging_events_created_at` | 127 | 82111 |
| `contact_field_definitions` | `contact_field_definitions_workspace_id_idx` | 133 | 0 |
| `campaign_recipients` | `campaign_recipients_context_scope_uidx` | 175 | 355851 |
| `conversation_label_links` | `conversation_label_links_label_id_idx` | 193 | 9107 |
| `contacts` | `contacts_workspace_id_external_reference_id_key` | 226 | 386958 |
| `onboarding_events` | `idx_onboarding_events_workspace_user` | 238 | 3172 |
| `contact_notes` | `idx_contact_notes_contact` | 279 | 277 |
| `journey_runs` | `journey_runs_pkey` | 312 | 349 |
| `contacts` | `idx_contacts_workspace_consent_state` | 332 | 4312674 |
| `onboarding_events` | `idx_onboarding_events_step` | 404 | 388 |
| `journeys` | `journeys_workspace_id_name_version_key` | 441 | 1595 |
| `conversation_attributions` | `conversation_attributions_pkey` | 456 | 458 |
| `campaigns` | `campaigns_workspace_id_id_uidx` | 482 | 489 |
| `templates` | `idx_templates_workspace_status` | 524 | 8483 |
| `workspace_invites` | `idx_workspace_invites_workspace_status` | 682 | 13 |
| `contact_tag_links` | `idx_contact_tag_links_tag` | 972 | 597445 |
| `tags` | `tags_workspace_id_label_key` | 1149 | 13476 |
| `templates` | `templates_pkey` | 1292 | 2041 |
| `message_click_events` | `message_click_events_message_idx` | 2618 | 0 |
| `responder_runs` | `idx_responder_runs_workspace_inbound` | 2618 | 0 |
| `responder_runs` | `idx_responder_runs_workspace_outbound` | 2618 | 0 |
| `message_drafts` | `idx_message_drafts_workspace_inbound` | 2619 | 0 |
| `whatsapp_flow_events` | `whatsapp_flow_events_workspace_event_message_idx` | 2620 | 36 |
| `conversation_attributions` | `conversation_attributions_first_touch_uidx` | 2870 | 1 |
| `messages` | `idx_messages_search_vector` | 2988 | 119408 |
| `contacts` | `contacts_workspace_id_id_uidx` | 3779 | 18465 |
| `conversation_assignees` | `conversation_assignees_pkey` | 4134 | 346 |
| `conversation_assignees` | `conversation_assignees_workspace_user_idx` | 4219 | 762554 |
| `saved_replies` | `saved_replies_workspace_id_idx` | 4463 | 0 |
| `whatsapp_provider_accounts` | `whatsapp_provider_accounts_workspace_active_idx` | 4710 | 4736 |
| `consent_events` | `idx_consent_events_contact_created` | 5574 | 280 |
| `app_releases` | `app_releases_version_key` | 6465 | 6400 |
| `campaign_recipients` | `idx_campaign_recipients_campaign_status` | 6660 | 1471401 |
| `campaign_recipients` | `campaign_recipients_campaign_id_contact_id_key` | 7307 | 59582 |
| `message_events` | `idx_message_events_message` | 7392 | 41215 |
| `message_drafts` | `idx_message_drafts_conversation_status` | 9057 | 0 |
| `messages` | `messages_workspace_id_client_message_id_key` | 12442 | 10 |
| `phone_number_routing` | `phone_number_routing_phone_number_id_key` | 12598 | 12597 |
| `messaging_events` | `idx_messaging_events_entity` | 14277 | 0 |
| `journey_run_waits` | `journey_run_waits_workspace_contact_channel_expires_idx` | 14289 | 40 |
| `outbox_jobs` | `outbox_jobs_workspace_id_dedupe_key_key` | 14418 | 441331 |

_Trimmed in markdown after 250 rows; see raw TSV for all 288 rows._

## Secret-shaped columns

| table | column | type |
|---|---|---|
| `agent_evaluations` | `input_tokens` | `integer` |
| `agent_evaluations` | `output_tokens` | `integer` |
| `ai_agent_executions` | `input_tokens` | `integer` |
| `ai_agent_executions` | `output_tokens` | `integer` |
| `ai_agents` | `max_tokens` | `integer` |
| `ai_thread_messages` | `input_tokens` | `integer` |
| `ai_thread_messages` | `output_tokens` | `integer` |
| `analytics_daily_token_spend` | `completion_tokens` | `bigint` |
| `analytics_daily_token_spend` | `prompt_tokens` | `bigint` |
| `analytics_daily_token_spend` | `total_tokens` | `bigint` |
| `inbound_webhook_configs` | `secret_prefix` | `text` |
| `llm_provider_configs` | `total_tokens_used` | `bigint` |
| `llm_usage_events` | `input_tokens` | `integer` |
| `llm_usage_events` | `output_tokens` | `integer` |
| `llm_usage_events` | `total_tokens` | `integer` |
| `message_click_events` | `tracking_token` | `text` |
| `responder_run_metrics_daily` | `input_tokens` | `bigint` |
| `responder_run_metrics_daily` | `output_tokens` | `bigint` |
| `responder_run_metrics_daily` | `total_tokens` | `bigint` |
| `responder_runs` | `input_tokens` | `integer` |
| `responder_runs` | `output_tokens` | `integer` |
| `responder_runs` | `total_tokens` | `integer` |
| `website_widget_channels` | `identity_token_ttl_seconds` | `integer` |

## Focus constraints and columns for next P0 issues

### Focus columns

| table | column | type | nullable | default |
|---|---|---|---|---|
| `broadcast_outbox` | `status` | `text` | NO | `'pending'::text` |
| `channels` | `phone_number_e164` | `text` | YES | `` |
| `contacts` | `email` | `text` | YES | `` |
| `contacts` | `phone_e164` | `text` | NO | `` |
| `phone_number_routing` | `display_phone_number` | `text` | YES | `` |
| `webhook_events` | `workspace_id` | `uuid` | YES | `` |
| `website_widget_visitors` | `email` | `text` | YES | `` |
| `website_widget_visitors` | `verified_email` | `text` | YES | `` |
| `website_widget_visitors` | `verified_phone_e164` | `text` | YES | `` |
| `workspace_invites` | `email` | `text` | NO | `` |

### Focus constraints

| table | constraint | type | check |
|---|---|---|---|
| `broadcast_outbox` | `2200_35742_1_not_null` | CHECK | `id IS NOT NULL` |
| `broadcast_outbox` | `2200_35742_2_not_null` | CHECK | `workspace_id IS NOT NULL` |
| `broadcast_outbox` | `2200_35742_3_not_null` | CHECK | `campaign_id IS NOT NULL` |
| `broadcast_outbox` | `2200_35742_4_not_null` | CHECK | `contact_id IS NOT NULL` |
| `broadcast_outbox` | `2200_35742_5_not_null` | CHECK | `phone_number IS NOT NULL` |
| `broadcast_outbox` | `2200_35742_6_not_null` | CHECK | `status IS NOT NULL` |
| `broadcast_outbox` | `2200_35742_9_not_null` | CHECK | `created_at IS NOT NULL` |
| `broadcast_outbox` | `broadcast_outbox_pkey` | PRIMARY KEY | `` |
| `channels` | `2200_18950_10_not_null` | CHECK | `is_active IS NOT NULL` |
| `channels` | `2200_18950_11_not_null` | CHECK | `metadata IS NOT NULL` |
| `channels` | `2200_18950_12_not_null` | CHECK | `created_at IS NOT NULL` |
| `channels` | `2200_18950_13_not_null` | CHECK | `updated_at IS NOT NULL` |
| `channels` | `2200_18950_14_not_null` | CHECK | `channel_type IS NOT NULL` |
| `channels` | `2200_18950_15_not_null` | CHECK | `auto_reply_mode IS NOT NULL` |
| `channels` | `2200_18950_17_not_null` | CHECK | `mm_api_enabled IS NOT NULL` |
| `channels` | `2200_18950_19_not_null` | CHECK | `mm_api_tos_signed IS NOT NULL` |
| `channels` | `2200_18950_1_not_null` | CHECK | `id IS NOT NULL` |
| `channels` | `2200_18950_21_not_null` | CHECK | `marketing_send_mode IS NOT NULL` |
| `channels` | `2200_18950_22_not_null` | CHECK | `mm_api_message_activity_sharing IS NOT NULL` |
| `channels` | `2200_18950_2_not_null` | CHECK | `workspace_id IS NOT NULL` |
| `channels` | `2200_18950_3_not_null` | CHECK | `provider IS NOT NULL` |
| `channels` | `channels_auto_reply_mode_check` | CHECK | `(auto_reply_mode = ANY (ARRAY['off'::text, 'draft'::text, 'auto_send'::text]))` |
| `channels` | `channels_channel_type_check` | CHECK | `(channel_type = ANY (ARRAY['test'::text, 'production'::text]))` |
| `channels` | `channels_marketing_send_mode_check` | CHECK | `(marketing_send_mode = ANY (ARRAY['cloud_api'::text, 'mm_api'::text, 'mm_api_strict'::text]))` |
| `channels` | `channels_provider_check` | CHECK | `(provider = ANY (ARRAY['meta_whatsapp_cloud'::text, 'website_widget'::text]))` |
| `channels` | `channels_provider_required_identity_check` | CHECK | `(((provider = 'meta_whatsapp_cloud'::text) AND (NULLIF(btrim(COALESCE(waba_id, ''::text)), ''::text) IS NOT NULL) AND (NULLIF(btrim(COALESCE(phone_number_id, ''::text)), ''::text) IS NOT NULL) AND (NULLIF(btrim(COALESCE(phone_number_e164, ''::text)), ''::text) IS NOT NULL)) OR ((provider = 'website_widget'::text) AND (waba_id IS NULL) AND (phone_number_id IS NULL) AND (phone_number_e164 IS NULL)))` |
| `channels` | `channels_auto_reply_agent_id_fkey` | FOREIGN KEY | `` |
| `channels` | `channels_provider_account_id_fkey` | FOREIGN KEY | `` |
| `channels` | `channels_workspace_id_fkey` | FOREIGN KEY | `` |
| `channels` | `channels_pkey` | PRIMARY KEY | `` |
| `channels` | `channels_workspace_id_phone_number_e164_key` | UNIQUE | `` |
| `channels` | `channels_workspace_id_phone_number_id_key` | UNIQUE | `` |
| `contacts` | `2200_18990_10_not_null` | CHECK | `total_orders IS NOT NULL` |
| `contacts` | `2200_18990_11_not_null` | CHECK | `lifetime_value_cents IS NOT NULL` |
| `contacts` | `2200_18990_14_not_null` | CHECK | `metadata IS NOT NULL` |
| `contacts` | `2200_18990_15_not_null` | CHECK | `created_at IS NOT NULL` |
| `contacts` | `2200_18990_16_not_null` | CHECK | `updated_at IS NOT NULL` |
| `contacts` | `2200_18990_1_not_null` | CHECK | `id IS NOT NULL` |
| `contacts` | `2200_18990_20_not_null` | CHECK | `consent_state IS NOT NULL` |
| `contacts` | `2200_18990_2_not_null` | CHECK | `workspace_id IS NOT NULL` |
| `contacts` | `2200_18990_4_not_null` | CHECK | `phone_e164 IS NOT NULL` |
| `contacts` | `2200_18990_8_not_null` | CHECK | `locale IS NOT NULL` |
| `contacts` | `2200_18990_9_not_null` | CHECK | `subscriber_status IS NOT NULL` |
| `contacts` | `contacts_consent_state_check` | CHECK | `(consent_state = ANY (ARRAY['unknown'::text, 'opted_in'::text, 'opted_out'::text]))` |
| `contacts` | `contacts_lifetime_value_cents_check` | CHECK | `(lifetime_value_cents >= 0)` |
| `contacts` | `contacts_total_orders_check` | CHECK | `(total_orders >= 0)` |
| `contacts` | `contacts_workspace_id_fkey` | FOREIGN KEY | `` |
| `contacts` | `contacts_pkey` | PRIMARY KEY | `` |
| `contacts` | `contacts_workspace_id_external_reference_id_key` | UNIQUE | `` |
| `contacts` | `contacts_workspace_id_phone_e164_key` | UNIQUE | `` |
| `phone_number_routing` | `2200_32984_1_not_null` | CHECK | `id IS NOT NULL` |
| `phone_number_routing` | `2200_32984_2_not_null` | CHECK | `phone_number_id IS NOT NULL` |
| `phone_number_routing` | `2200_32984_3_not_null` | CHECK | `workspace_id IS NOT NULL` |
| `phone_number_routing` | `2200_32984_4_not_null` | CHECK | `channel_id IS NOT NULL` |
| `phone_number_routing` | `2200_32984_7_not_null` | CHECK | `is_active IS NOT NULL` |
| `phone_number_routing` | `2200_32984_8_not_null` | CHECK | `created_at IS NOT NULL` |
| `phone_number_routing` | `2200_32984_9_not_null` | CHECK | `updated_at IS NOT NULL` |
| `phone_number_routing` | `phone_number_routing_channel_id_fkey` | FOREIGN KEY | `` |
| `phone_number_routing` | `phone_number_routing_workspace_id_fkey` | FOREIGN KEY | `` |
| `phone_number_routing` | `phone_number_routing_pkey` | PRIMARY KEY | `` |
| `phone_number_routing` | `phone_number_routing_phone_number_id_key` | UNIQUE | `` |
| `webhook_events` | `2200_19258_10_not_null` | CHECK | `signature_valid IS NOT NULL` |
| `webhook_events` | `2200_19258_11_not_null` | CHECK | `request_headers IS NOT NULL` |
| `webhook_events` | `2200_19258_13_not_null` | CHECK | `payload IS NOT NULL` |
| `webhook_events` | `2200_19258_14_not_null` | CHECK | `processing_status IS NOT NULL` |
| `webhook_events` | `2200_19258_15_not_null` | CHECK | `attempt_count IS NOT NULL` |
| `webhook_events` | `2200_19258_17_not_null` | CHECK | `received_at IS NOT NULL` |
| `webhook_events` | `2200_19258_1_not_null` | CHECK | `id IS NOT NULL` |
| `webhook_events` | `2200_19258_4_not_null` | CHECK | `direction IS NOT NULL` |
| `webhook_events` | `2200_19258_5_not_null` | CHECK | `source IS NOT NULL` |
| `webhook_events` | `webhook_events_attempt_count_check` | CHECK | `(attempt_count >= 0)` |
| `webhook_events` | `webhook_events_channel_id_fkey` | FOREIGN KEY | `` |
| `webhook_events` | `webhook_events_workspace_id_fkey` | FOREIGN KEY | `` |
| `webhook_events` | `webhook_events_pkey` | PRIMARY KEY | `` |
| `webhook_events` | `webhook_events_dedupe_key_key` | UNIQUE | `` |
| `webhook_events` | `webhook_events_source_delivery_id_key` | UNIQUE | `` |
| `website_widget_visitors` | `2200_57379_10_not_null` | CHECK | `last_seen_at IS NOT NULL` |
| `website_widget_visitors` | `2200_57379_13_not_null` | CHECK | `identity_state IS NOT NULL` |
| `website_widget_visitors` | `2200_57379_1_not_null` | CHECK | `id IS NOT NULL` |
| `website_widget_visitors` | `2200_57379_21_not_null` | CHECK | `verified_custom_fields IS NOT NULL` |
| `website_widget_visitors` | `2200_57379_22_not_null` | CHECK | `attributes IS NOT NULL` |
| `website_widget_visitors` | `2200_57379_2_not_null` | CHECK | `workspace_id IS NOT NULL` |
| `website_widget_visitors` | `2200_57379_3_not_null` | CHECK | `channel_id IS NOT NULL` |
| `website_widget_visitors` | `2200_57379_4_not_null` | CHECK | `provider IS NOT NULL` |
| `website_widget_visitors` | `2200_57379_8_not_null` | CHECK | `metadata IS NOT NULL` |
| `website_widget_visitors` | `2200_57379_9_not_null` | CHECK | `first_seen_at IS NOT NULL` |
| `website_widget_visitors` | `website_widget_visitors_external_id_not_blank` | CHECK | `((external_visitor_id IS NULL) OR (NULLIF(btrim(external_visitor_id), ''::text) IS NOT NULL))` |
| `website_widget_visitors` | `website_widget_visitors_identity_state_check` | CHECK | `(identity_state = ANY (ARRAY['anonymous'::text, 'claimed'::text, 'verified'::text]))` |
| `website_widget_visitors` | `website_widget_visitors_provider_check` | CHECK | `(provider = 'website_widget'::text)` |
| `website_widget_visitors` | `website_widget_visitors_channel_provider_fkey` | FOREIGN KEY | `` |
| `website_widget_visitors` | `website_widget_visitors_contact_id_fkey` | FOREIGN KEY | `` |
| `website_widget_visitors` | `website_widget_visitors_workspace_id_fkey` | FOREIGN KEY | `` |
| `website_widget_visitors` | `website_widget_visitors_pkey` | PRIMARY KEY | `` |
| `workspace_invites` | `2200_20541_11_not_null` | CHECK | `created_at IS NOT NULL` |
| `workspace_invites` | `2200_20541_12_not_null` | CHECK | `updated_at IS NOT NULL` |
| `workspace_invites` | `2200_20541_1_not_null` | CHECK | `id IS NOT NULL` |
| `workspace_invites` | `2200_20541_2_not_null` | CHECK | `workspace_id IS NOT NULL` |
| `workspace_invites` | `2200_20541_3_not_null` | CHECK | `email IS NOT NULL` |
| `workspace_invites` | `2200_20541_4_not_null` | CHECK | `role IS NOT NULL` |
| `workspace_invites` | `2200_20541_5_not_null` | CHECK | `status IS NOT NULL` |
| `workspace_invites` | `workspace_invites_email_status_check` | CHECK | `(email_status = ANY (ARRAY['queued'::text, 'send_failed'::text, 'sent'::text, 'delivered'::text, 'delivery_delayed'::text, 'bounced'::text, 'complained'::text]))` |
| `workspace_invites` | `workspace_invites_status_check` | CHECK | `(status = ANY (ARRAY['pending'::text, 'accepted'::text, 'revoked'::text, 'expired'::text]))` |
| `workspace_invites` | `workspace_invites_workspace_id_fkey` | FOREIGN KEY | `` |
| `workspace_invites` | `workspace_invites_pkey` | PRIMARY KEY | `` |

## BORD-714..BORD-718 readiness observations

- `webhook_events.workspace_id` live nullable flag: **YES**. BORD-715 should proceed if `YES`.
- `broadcast_outbox` CHECK constraints discovered: **7**; finite allowed-value status CHECK detected: **False**. The only status-related CHECK is `status IS NOT NULL`, so BORD-717 remains valid.
- `contacts` CHECK constraints discovered: **14**.
- `channels` CHECK constraints discovered: **18**.
- `workspace_invites` CHECK constraints discovered: **9**.
- `website_widget_visitors` CHECK constraints discovered: **13**.
- `phone_number_routing` CHECK constraints discovered: **7**.
- `outbox_jobs` live index count: **6**.
- `broadcast_outbox` live index count: **2**.
- `messages` live index count: **11**.
- `conversations` live index count: **13**.
- `webhook_events` live index count: **7**.
- `responder_runs` live index count: **11**.
- `message_drafts` live index count: **5**.
- `llm_usage_events` live index count: **10**.
- `analytics_daily_message_volume` live index count: **3**.
- `analytics_daily_agent_usage` live index count: **3**.
- `analytics_daily_token_spend` live index count: **3**.
- `message_events` live index count: **3**.
- `message_click_events` live index count: **3**.
- `journey_runs` live index count: **3**.
- `journey_run_waits` live index count: **3**.
- `inbound_webhook_runs` live index count: **4**.

## Blockers / uncertainty

- `pg_stat_user_tables.n_live_tup` is an estimate, not an exact count. Use `count(*)` only where necessary and safe.
- Index usefulness requires `EXPLAIN` against actual application queries; this baseline only inventories existing indexes.
- RLS policy correctness requires adversarial access tests; this baseline only reports configured policies.
