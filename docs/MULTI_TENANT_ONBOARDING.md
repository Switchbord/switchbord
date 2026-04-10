# Multi-Tenant Workspace Onboarding

## Overview

Replace the single-tenant bootstrap model (BORD-45) with a proper multi-tenant
onboarding flow. Any authenticated user who doesn't belong to a workspace can
create one. Users who are invited join an existing workspace.

## User Flow

```
Sign Up → Confirm Email → Auth Callback → /
  ├─ Has workspace membership? → /inbox (or /setup if onboarding incomplete)
  ├─ Has pending invite? → auto-accept → /inbox
  └─ No workspace? → /create-workspace → fill form → /setup
```

## Changes

### 1. Database Layer (`packages/database`)

**New export: `createWorkspace`**
- Inserts a new `workspaces` row with user-provided name + auto-slug
- Creates `workspace_members` row with role=owner for the creator
- Inserts audit log entry
- Returns the new WorkspaceContext

**New export: `getUserWorkspaces`**
- Given a userId, returns all workspaces where user is a member
- Used by routing logic to determine where to send the user

**Modify: `resolveOperatorAccessInSupabase`**
- Remove the `readSingleWorkspace` upsert-from-env-var approach
- Instead: look up user's workspace memberships
- If user has 1+ memberships → return active with first workspace (alpha: single workspace per user)
- If user has 0 memberships → check for pending invites by email
  - If invite found → accept it, return active
  - If no invite → return new status `"no_workspace"` 
- Remove all bootstrap env var logic (WORKSPACE_BOOTSTRAP_ADMIN_EMAILS, WORKSPACE_ALLOW_FIRST_CLAIM)

**Modify: all functions using `readSingleWorkspace`**
- For alpha, these are called from authenticated app routes that already resolved workspace
- Thread workspace ID through from the app layer rather than re-resolving from env
- Phase 1 shortcut: keep readSingleWorkspace for functions called by worker/api 
  (they operate on a specific workspace from the webhook/job context)

### 2. App Routing (`apps/app`)

**Modify: `app/page.tsx`**
- After auth, call `resolveOperatorWorkspaceAccess`
- If `status === "active"` → redirect to /inbox or /setup
- If `status === "no_workspace"` → redirect to `/create-workspace`
- If `status === "pending_access"` → redirect to `/pending-access` (email not confirmed)

**New: `app/create-workspace/page.tsx`**
- Server component that checks auth (redirect to sign-in if not authenticated)
- Renders `<CreateWorkspaceForm />`

**New: `components/create-workspace-form.tsx`**
- Client component with form fields:
  - Workspace name (required) — e.g. "Acme Corp"
  - Auto-generates slug preview (e.g. "acme-corp") 
  - Timezone dropdown (default from browser)
- On submit: POST to `/api/workspaces` 
- On success: redirect to `/setup`

**New: `app/api/workspaces/route.ts`**
- POST handler: validates input, calls `createWorkspace`, returns workspace
- Requires authenticated user with no existing workspace

**Modify: `app/pending-access/page.tsx`**
- Remove the bootstrap misconfiguration branch entirely
- Keep only the "ask an admin" message for invited-but-not-yet-provisioned users

### 3. Cleanup

- Remove `WORKSPACE_BOOTSTRAP_ADMIN_EMAILS` from env schemas and .env.example
- Remove `WORKSPACE_ALLOW_FIRST_CLAIM` from env schemas and .env.example  
- Remove `resolveProvisioningMode()` helper
- Remove `canBootstrapEmail()` helper
- Update `splitEmailList` — keep if used elsewhere, remove if only for bootstrap

### 4. Database Keys (`packages/database/keys.ts`)

- Remove `DEFAULT_WORKSPACE_SLUG` — no longer needed for workspace resolution
- Keep it temporarily if worker still needs it for webhook routing (phase 1)

## Schema

No migrations needed — the existing `workspaces` and `workspace_members` tables
already support multiple workspaces. The constraint was in the application code
(`readSingleWorkspace` always upserts one workspace from env).

## Edge Cases

- **User signs up, creates workspace, gets invited to another**: For alpha, 
  users have one workspace. Show the invite but don't allow switching yet.
- **Slug collision**: Generate unique slug with suffix if taken.
- **Worker webhook routing**: Worker receives webhooks for a specific phone number.
  The phone_number_configs table already has workspace_id. No change needed.
