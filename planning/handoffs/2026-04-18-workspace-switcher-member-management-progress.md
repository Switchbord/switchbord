# Progress Log: Workspace Switcher + Member Management (BORD-276 / BORD-275)

## Current state snapshot

Work is partially implemented in working tree (main, uncommitted) across apps/app, packages/database, and packages/domain.

Implemented so far:
- Workspace cookie helper (`apps/app/lib/workspace-cookie.ts`)
- Request-scoped resolver wrapper (`apps/app/lib/operator-access.ts`)
- Workspace switch API route (`apps/app/app/api/workspaces/switch/route.ts`)
- Sidebar workspace switcher UI + wiring from app shell
- New `/settings/workspaces` page scaffold
- Role-model updates in domain + settings zod schemas (`billing`, `user`)
- Billing access guard (`requireBillingAccess`) + billing route/page guard updates
- Initial access-management role-picker UI scaffold

## Findings requiring follow-up before ship

1) Access member PATCH endpoint not implemented
- `apps/app/app/api/settings/access/members/[userId]/route.ts` currently returns `501 workspace_member_role_update_not_implemented`.
- Need DB + impl helper to perform role update with guardrails.

2) Access panel type/runtime issues
- `apps/app/components/access-management-panel.tsx` uses `SettingsOverview[...]` type references without importing `SettingsOverview`.
- Client component imports and uses `redirect()` from `next/navigation`; this should be replaced with client-safe behavior.

3) Incomplete server-side cookie scoping in settings path
- `apps/app/app/settings/layout.tsx` resolves `ws` via `resolveCallerWorkspace()` and fetches overview using `ws.id`, which can ignore selected workspace cookie.
- Should use active workspace from `resolveOperatorWorkspaceAccessForRequest()` for settings overview.

4) Onboarding check in app shell may ignore selected workspace
- `apps/app/components/app-shell.tsx` onboarding event lookup currently uses `resolveCallerWorkspace()` fallback path.
- Should use active workspace from access resolver to keep onboarding state aligned with selected workspace.

5) Database helper gap for member role update
- No `updateWorkspaceMemberRoleInSupabase` / impl wrapper yet.
- Need role change guardrails:
  - reject self-role update via this endpoint
  - owner role transfer blocked in this endpoint
  - prevent demoting last owner

6) Migrations still missing for new enum values + backfill
- Required migration split remains to be added:
  - enum ADD VALUE migration(s)
  - role backfill migration (`developer/analyst -> admin`, `agent/viewer -> user`)
- RLS policy impact: existing owner/admin mutation policies remain valid; no write-expansion needed for `billing`.

## Recommended next execution sequence

1. Implement DB + impl member-role update helper with sole-owner guard.
2. Wire PATCH `/api/settings/access/members/[userId]` to the new helper.
3. Fix access-management-panel typing + client redirect behavior.
4. Finish cookie-aware scoping in settings layout + app-shell onboarding check.
5. Add split Supabase migrations for enum values and role backfill.
6. Run format/typecheck/tests, then commit and push.
