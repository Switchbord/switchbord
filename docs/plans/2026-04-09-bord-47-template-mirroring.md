# BORD-47: Template Mirroring and Send Validation

## Status: planned, blocked on BORD-49 (Meta credentials)

## What exists today

- `templates` table in Supabase with columns: id, workspace_id, name, category, locale, status, variables (json), preview, synced_at
- `fetchTemplatesForWorkspace()` reads templates from DB
- `listTemplatesFromSupabase()` exposes them via API
- `buildMetaSendPayload()` in @repo/whatsapp constructs template send payloads
- GET /internal/templates API route
- No Meta API template sync exists yet
- No send-time template validation exists yet

## What needs to be built

### 1. Meta Template API Client (packages/whatsapp)

Add a `fetchMetaTemplates()` function that calls:
```
GET https://graph.facebook.com/v25.0/{waba-id}/message_templates
  ?fields=name,status,category,language,components
  &limit=100
```

Auth: Bearer token from WHATSAPP_META_ACCESS_TOKEN.
Pagination: handle `paging.cursors.after` for full sync.

### 2. Template Sync Function (packages/database)

Add `syncTemplatesFromMetaInSupabase()` that:
1. Fetches all templates from Meta API
2. Upserts into `templates` table (match on workspace_id + name + locale)
3. Marks templates not in Meta response as `status: 'deleted'`
4. Updates `synced_at` timestamp
5. Returns sync summary (added, updated, removed counts)

### 3. Sync Job Type in Worker

Add outbox job type `template.sync` that:
1. Resolves workspace context
2. Calls syncTemplatesFromMetaInSupabase
3. Logs result to audit_logs

Trigger: manual via API + periodic (e.g., every 6 hours via cron or outbox schedule).

### 4. API Endpoints

- POST /internal/templates/sync -- trigger manual sync
- The existing GET /internal/templates already works

### 5. Send Validation (packages/whatsapp or packages/database)

Before queueing a template send:
1. Look up template by name + locale in local DB
2. Verify status is 'approved'
3. Validate variable count matches template component structure
4. Reject with clear error if template not found or not approved

### 6. Migration (if needed)

The templates table exists but may need:
- `components` jsonb column for storing template structure
- `meta_template_id` for Meta's template ID
- Index on (workspace_id, name, locale)

## Implementation order

1. Add Meta template fetch to @repo/whatsapp (needs BORD-49 credentials)
2. Add sync function to @repo/database
3. Add sync job type to worker
4. Add POST /internal/templates/sync endpoint
5. Add send-time validation to template send path
6. Add periodic sync schedule

## Blocked on

- BORD-49: Need real Meta credentials to test the template API
- Without credentials, we can write the code but can't test it

## What we CAN do now

- Scaffold the Meta API client with proper types
- Write the sync logic against mock data
- Add the validation layer
- Write tests with mocked Meta responses
