# Handoff: Workspace Switcher + Member Management
## BORD-276 + BORD-275

**Prepared:** 2026-04-18  
**Status:** Ready to implement  
**Linear:** BORD-276 (workspace switcher), BORD-275 (member management)

---

## 1. What you are building

Two interlocking features that together unlock multi-user workspaces for alpha:

**BORD-276 — Workspace switcher**
- Show the current workspace name + role in the sidebar below the logo
- For users with multiple memberships: dropdown to switch between them
- Switching writes a signed `current_workspace_id` cookie and navigates to `/inbox`
- Server-side resolver respects the cookie (with membership verification), falls back to `memberships[0]`

**BORD-275 — Member management**
- Simplify the role model from 6 roles → 4: `owner`, `admin`, `billing`, `user`
- `/settings/access` shows all members with role picker + invite form
- Add `billing` role to DB enum; migrate `developer/analyst → admin`, `agent/viewer → user`
- Owner-transfer flow with email confirmation
- Leave-workspace flow with sole-owner guard
- Settings page role-gating: `/settings/billing` only accessible to owner/billing

---

## 2. Current state of the repo

### What already exists (don't rebuild these)

```
packages/database/src/supabase-adapter.ts
  - getUserWorkspacesFromSupabase(admin, userId) → WorkspaceMembership[]
  - resolveOperatorAccessInSupabase(admin, input) → OperatorAccessState
  - resolveCallerWorkspaceFromSupabase(admin, userId) → WorkspaceContext
  - createWorkspaceInviteInSupabase / revokeWorkspaceInviteInSupabase
  - removeWorkspaceMember (exported from impl.ts)

packages/database/src/impl.ts
  - getUserWorkspaces(userId)
  - resolveOperatorWorkspaceAccess(input)
  - resolveCallerWorkspace(userId)
  - createWorkspaceInvite / revokeWorkspaceInvite
  - removeWorkspaceMember

apps/app/lib/settings-auth.ts
  - requireSettingsAccess() → { role, userId, workspaceId }
  - requireAccessManagementAccess() → { role, userId, workspaceId }
  Both call resolveOperatorWorkspaceAccess internally.

apps/app/components/access-management-panel.tsx
  - Existing invite form (email + role + expiry)
  - Pending invites list with revoke
  - Members list with remove
  - Uses WorkspaceMemberRole type from @repo/domain

apps/app/app/api/settings/access/invites/route.ts   — POST (create invite)
apps/app/app/api/settings/access/invites/[inviteId]/route.ts — DELETE (revoke)
apps/app/app/api/settings/access/members/[userId]/route.ts  — DELETE (remove member)
```

### Current DB schema (member_role enum)

```sql
-- supabase/migrations/20260322120000_initial_schema.sql
create type public.member_role as enum (
  'owner', 'admin', 'agent', 'analyst', 'developer', 'viewer'
);

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.member_role not null default 'agent',
  created_at timestamptz not null default timezone('utc', now()),
  primary key (workspace_id, user_id)
);
```

### Current workspace resolution flow

```
User request → proxy.ts (updateSession) → settings-auth.ts → resolveOperatorWorkspaceAccess
  → resolveOperatorAccessInSupabase(admin, { userId, email, emailConfirmed })
    → getUserWorkspacesFromSupabase(admin, userId)
    → memberships.length > 0 → return memberships[0]  ← HARDCODED FIRST
    → check pending invite → accept it → return that workspace
    → no membership → no_workspace
```

**There is no `current_workspace_id` cookie anywhere in the codebase today.** The JWT hook (`custom_jwt_claims`) injects the user's first workspace into the JWT, but it's not used for routing yet.

### Current sidebar

```
apps/app/components/operator-sidebar.tsx
SidebarLogo() → shows wordmark/icon only, no workspace name
```

### What does NOT exist yet

- `current_workspace_id` cookie write/read logic
- Workspace switcher UI component
- `billing` role in the DB enum
- Role-change API endpoint (`PATCH /api/settings/access/members/[userId]`)
- Owner-transfer flow
- Leave-workspace flow
- `/settings/workspaces` page
- The 4-role simplification migration

---

## 3. Recommended implementation order

### Step 1: DB migration (BORD-275 prerequisite)

Create `supabase/migrations/20260418000001_member_role_billing.sql`:

```sql
-- Add 'billing' to member_role enum
-- Must be separate from any migration that creates objects referencing it
ALTER TYPE public.member_role ADD VALUE IF NOT EXISTS 'billing';
```

Then separately, `supabase/migrations/20260418000002_role_consolidation.sql`:

```sql
-- Migrate legacy roles to simplified 4-role model
-- developer / analyst → admin
-- agent / viewer → user  (NOTE: 'user' is new — add it first)
ALTER TYPE public.member_role ADD VALUE IF NOT EXISTS 'user';

UPDATE public.workspace_members
SET role = 'admin'
WHERE role IN ('developer', 'analyst');

UPDATE public.workspace_members  
SET role = 'user'
WHERE role IN ('agent', 'viewer');

-- After data migration, old enum values can't be removed from Postgres enums
-- without recreating the type. Leave them in the DB; enforce the 4-value set
-- at the application layer (TypeScript + Zod validation).
```

**IMPORTANT:** Postgres does NOT support `DROP VALUE` from enums. You can add new values and stop using old ones, but cannot remove them. Enforce the simplified set in TypeScript only.

### Step 2: Domain types update

In `packages/domain/src/types.ts`, update `WorkspaceMemberRole`:

```typescript
// Before:
export type WorkspaceMemberRole = "owner" | "admin" | "agent" | "analyst" | "developer" | "viewer";

// After (accept old values too for backward compat during migration):
export type WorkspaceMemberRole = "owner" | "admin" | "billing" | "user"
  // Legacy — accepted from DB but not offered in UI:
  | "agent" | "analyst" | "developer" | "viewer";
  
// The 4 canonical roles for the UI:
export type CanonicalMemberRole = "owner" | "admin" | "billing" | "user";
```

### Step 3: Workspace cookie + resolver (BORD-276 core)

**3a. Write a cookie helper** at `apps/app/lib/workspace-cookie.ts`:

```typescript
import { cookies } from 'next/headers';

const COOKIE_NAME = 'swb_workspace_id';
const COOKIE_OPTIONS = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'lax' as const,
  path: '/',
  maxAge: 60 * 60 * 24 * 30, // 30 days
};

export const getWorkspaceCookie = async (): Promise<string | null> => {
  const jar = await cookies();
  return jar.get(COOKIE_NAME)?.value ?? null;
};

export const setWorkspaceCookie = (response: Response, workspaceId: string) => {
  // For use in API route responses
};

// For use in Server Actions / route handlers:
export const WORKSPACE_COOKIE_NAME = COOKIE_NAME;
export const WORKSPACE_COOKIE_OPTIONS = COOKIE_OPTIONS;
```

**3b. Update `resolveOperatorAccessInSupabase`** to accept an optional `preferredWorkspaceId` parameter:

```typescript
export const resolveOperatorAccessInSupabase = async (
  admin: SupabaseClient<Database>,
  input: {
    readonly userId: string;
    readonly email?: string | null;
    readonly emailConfirmed?: boolean;
    readonly preferredWorkspaceId?: string | null; // NEW — from cookie
  },
): Promise<OperatorAccessState> => {
  const memberships = await getUserWorkspacesFromSupabase(admin, input.userId);

  if (memberships.length > 0) {
    // Try preferred workspace first (from cookie)
    const preferred = input.preferredWorkspaceId
      ? memberships.find(m => m.workspace.id === input.preferredWorkspaceId)
      : null;
    const active = preferred ?? memberships[0];
    
    return { status: 'active', workspace: active.workspace, role: active.role, ... };
  }
  // ... rest unchanged
};
```

**3c. Update `requireAuthorizedRole` in `settings-auth.ts`** to pass the cookie:

```typescript
import { getWorkspaceCookie } from './workspace-cookie';

const requireAuthorizedRole = async (allowedRoles) => {
  const authState = await auth();
  const preferredWorkspaceId = await getWorkspaceCookie();
  
  const access = await resolveOperatorWorkspaceAccess({
    userId: authState.userId,
    email: authState.user?.email,
    emailConfirmed: Boolean(authState.user?.email_confirmed_at),
    preferredWorkspaceId, // NEW
  });
  // ... rest unchanged
};
```

**3d. Create workspace-switch API route** at `apps/app/app/api/workspaces/switch/route.ts`:

```typescript
export const POST = async (request: Request) => {
  const { workspaceId } = await request.json();
  const { userId } = await requireSettingsAccess(); // or minimal auth check
  
  // Verify the user is actually a member before setting the cookie
  const workspaces = await getUserWorkspaces(userId);
  const membership = workspaces.find(m => m.workspace.id === workspaceId);
  if (!membership) return NextResponse.json({ error: 'forbidden' }, { status: 403 });
  
  const response = NextResponse.json({ success: true });
  response.cookies.set(WORKSPACE_COOKIE_NAME, workspaceId, WORKSPACE_COOKIE_OPTIONS);
  return response;
};
```

### Step 4: Sidebar workspace display (BORD-276 UI)

In `apps/app/components/operator-sidebar.tsx`, add below `SidebarLogo`:

```tsx
// Single workspace: just show name + role badge
// Multi-workspace: DropdownMenu with all workspaces + switch action
```

Fetch workspace list via a server component or pass down from `AppShell` (which already gets SettingsOverview context via `SettingsOverviewProvider`). The `getUserWorkspaces` call should be in the server-side page that renders AppShell, not in the client component directly.

### Step 5: Role-change API + UI (BORD-275)

Add `PATCH /api/settings/access/members/[userId]/route.ts`:

```typescript
export const PATCH = async (request, { params }) => {
  const { userId: actorId, workspaceId } = await requireAccessManagementAccess();
  const { userId: targetId } = await params;
  const { role } = updateMemberRoleSchema.parse(await request.json());
  
  // Guards: cannot demote last owner; cannot change own role; billing needs extra flag
  const overview = await updateMemberRole({ actorId, targetId, workspaceId, role });
  return NextResponse.json({ overview });
};
```

Update `access-management-panel.tsx` to show a role `<Select>` per member row with 4 options.

### Step 6: Owner transfer + leave workspace

- Owner transfer: separate confirmation dialog, sends email (or just shows a confirm prompt for alpha)
- Leave workspace: `DELETE /api/workspaces/[workspaceId]/members/me` — guards against sole owner

---

## 4. Files to create

```
supabase/migrations/20260418000001_member_role_billing.sql
supabase/migrations/20260418000002_role_consolidation.sql
apps/app/lib/workspace-cookie.ts
apps/app/app/api/workspaces/switch/route.ts
apps/app/app/api/settings/access/members/[userId]/route.ts  (add PATCH to existing file)
apps/app/app/settings/workspaces/page.tsx  (list all workspaces + create/leave)
```

## 5. Files to modify

```
packages/domain/src/types.ts                         — WorkspaceMemberRole + CanonicalMemberRole
packages/database/src/supabase-adapter.ts            — resolveOperatorAccessInSupabase (add preferredWorkspaceId)
packages/database/src/impl.ts                        — resolveOperatorWorkspaceAccess (pass-through)
apps/app/lib/settings-auth.ts                        — requireAuthorizedRole (read cookie)
apps/app/components/operator-sidebar.tsx             — SidebarLogo + workspace display
apps/app/components/access-management-panel.tsx      — role picker per member row
apps/app/app/api/settings/access/invites/route.ts    — allow 'billing'/'user' as invite roles
```

---

## 6. Relevant skills to load

Load these skills before starting:

- **`multi-tenant-workspace-scoping`** — threading workspaceId through settings routes; the optional-with-fallback pattern; `resolveCallerWorkspace` and `requireSettingsAccess` usage. Critical reading.
- **`switchbord-orientation`** — full repo shape, key file locations, DB typing rules, proxy.ts pitfall.
- **`switchbord-security-precommit`** — run through the checklist before any commit touching auth/access.
- **`subagent-driven-development`** — if breaking into parallel subagents, read the worktree isolation section.
- **`nextjs-reactive-settings-context`** — the SettingsOverviewProvider pattern; how to push updated overviews back to context after mutations.

---

## 7. Critical pitfalls and anti-patterns

### 7.1 DO NOT add middleware.ts

`apps/app` uses `proxy.ts` (Next.js proxy pattern). Adding `middleware.ts` alongside it causes a build error: "Both middleware file and proxy file detected." All auth guards live in `proxy.ts` + `settings-auth.ts`.

### 7.2 Postgres enum ADD VALUE transaction constraint

`ALTER TYPE member_role ADD VALUE 'billing'` cannot be used in the same transaction as any object that references the new value (indexes, functions, constraints). Split into two migration files: one for the enum addition, one for everything else. See the outbox_retry migration incident — we hit this exact bug today with `rate_limited`.

### 7.3 Postgres cannot DROP enum values

You can add `billing` and `user` to the enum. You cannot remove `agent`, `analyst`, `developer`, `viewer`. These will remain in the DB enum forever. Enforce the 4-role simplified model at the TypeScript/Zod layer only. Your API routes should reject old role values; the DB will still accept them (from old rows during migration window).

### 7.4 JWT workspace_id is stale

The JWT hook (`custom_jwt_claims`) injects `app_metadata.workspace_id` as the user's first workspace. For single-workspace alpha users this is fine. Do NOT use the JWT's `workspace_id` as the source of truth for the cookie-based switcher — the JWT only refreshes on token rotation. Always verify the preferred workspace against live `workspace_members` rows, not the JWT claim.

### 7.5 resolveOperatorAccessInSupabase returns memberships[0] today

This is the entire alpha-safe assumption. **Every** server page and API route calls through `requireSettingsAccess` → `resolveOperatorWorkspaceAccess` → `memberships[0]`. When you change the resolver to respect the cookie, you must ensure the cookie is always verified against actual membership. A user who:
- Has workspace A in cookie
- Was removed from workspace A
...must NOT get workspace A's data. The membership verification in the switch route is essential.

### 7.6 write-read consistency (the phantom row bug pattern)

The existing workspace resolver finds `memberships[0]` by `created_at ASC`. When the switcher changes the active workspace, you must update both the cookie AND any cached data. If the SettingsOverviewProvider caches overview at page load and the workspace switcher changes the cookie without a full navigation, the context will show stale data. Safest approach: always do a full `router.push('/inbox')` after switching, not a soft navigation.

### 7.7 The `getWorkspaceRole` function in impl.ts is broken for multi-tenant

```typescript
// packages/database/src/impl.ts ~line 356
export const getWorkspaceRole = async (userId: string) => {
  const workspace = await getWorkspaceContextFromSupabase(createAdminClient()); // ← reads DEFAULT_WORKSPACE_SLUG
  // ...
```

This function resolves the workspace from `DEFAULT_WORKSPACE_SLUG`, not from the caller's session. It will return the wrong role for multi-workspace users. Do NOT use `getWorkspaceRole()` anywhere in the new code — use `requireSettingsAccess().role` or `requireAccessManagementAccess().role` instead.

### 7.8 RLS already enforces owner/admin for workspace_members writes

The existing RLS policy on `workspace_members` already requires `owner` or `admin` role for all mutations. Your API routes should still enforce this at the application layer (for clear error messages and audit), but the DB is a safety net. Do not accidentally bypass RLS by using `createAdminClient()` (service_role) for member mutations — use `createAdminClient()` is fine for reads, but be aware it bypasses RLS.

### 7.9 The `billing` role needs RLS policy updates

When you add `billing` to the enum, audit every RLS policy that checks for `owner` or `admin` to see if `billing` should also be included. The billing role should be able to:
- `SELECT` on workspaces (to see workspace settings)
- NOT `INSERT/UPDATE/DELETE` on workspace_members (no user management)
- Access billing-specific data when that table exists

Current policies check `has_workspace_role(workspace_id, array['owner', 'admin'])` — these do NOT need updating for billing (billing users can't manage members). But any new billing-specific policy will need to reference the new role.

### 7.10 Role-change cannot demote the last owner

Before any `UPDATE workspace_members SET role = X WHERE user_id = target` where target is an owner, check that there is at least one other owner in the workspace. Return a `sole_owner` error if not. This must be a server-side check — do not rely on the UI to prevent it.

### 7.11 Cookie scope and Next.js App Router

In Next.js App Router, `cookies()` from `next/headers` is only available in Server Components, Route Handlers, and Server Actions. It is NOT available in Client Components. The workspace switcher UI must call a Route Handler (`POST /api/workspaces/switch`) which then sets the cookie in the response — it cannot set cookies directly from client-side code.

### 7.12 Signed cookies vs unsigned

For alpha, an unsigned HttpOnly cookie is acceptable. The membership verification in the switch route provides the security guarantee (the cookie value is verified against DB membership on every request in `requireAuthorizedRole`). If you want signing, use a HMAC with `SUPABASE_JWT_SECRET` as the key — but this is not required for alpha.

### 7.13 Sidebar data fetching pattern

The sidebar is rendered inside `AppShell` which is a server component. The workspace list for the switcher dropdown should be fetched at the server component level (alongside the existing `getSettingsOverview` call in the page), then passed as props to the client-side sidebar. Do NOT fetch workspace list from the client sidebar component — it would require an extra client-side API call and flash of loading state.

### 7.14 1-workspace-per-user alpha constraint

The create-workspace API (`apps/app/app/api/workspaces/route.ts`) currently returns 409 if the user already owns a workspace. For the switcher to work with multiple workspaces, you need to either:
- Lift the 1-workspace constraint (proper multi-workspace)
- OR leave the constraint but still render the switcher UI for users who were invited to other workspaces (they have 1 owned + N invited)

The Linear ticket says multi-workspace support is the goal. The 1-owned-workspace limit was an alpha safety guard — you can remove it now that workspace-scoping is solid.

### 7.15 biome format before committing

Every commit must pass `pnpm biome format --write .` before push. CI will fail otherwise. Subagents never do this. Run it in the controller before every push.

---

## 8. Acceptance criteria checklist

BORD-276:
- [ ] Single-workspace users see workspace name + role label below logo in sidebar
- [ ] Multi-workspace users see dropdown switcher with all workspaces
- [ ] Switching workspace sets `swb_workspace_id` cookie + navigates to `/inbox`
- [ ] Cookie is verified against `workspace_members` on every request (no unauthorized access)
- [ ] Falling back to `memberships[0]` when no cookie or invalid cookie
- [ ] `/settings/workspaces` page lists all memberships with create/leave actions

BORD-275:
- [ ] `billing` and `user` added to `member_role` DB enum
- [ ] Existing members migrated (developer/analyst → admin, agent/viewer → user)
- [ ] Role picker in `/settings/access` shows 4 options (owner/admin/billing/user)
- [ ] `PATCH /api/settings/access/members/[userId]` with last-owner guard
- [ ] Owner-transfer flow (confirmation required)
- [ ] Leave-workspace flow with sole-owner guard
- [ ] `/settings/billing` page gated to owner/billing roles only
- [ ] `WorkspaceMemberRole` in domain types updated to `CanonicalMemberRole` for new code

---

## 9. Testing notes

- After the migration, run `supabase migration list --linked` to verify both migrations applied cleanly
- Test the sole-owner guard: create a 1-member workspace, try to change own role — should get `sole_owner` error
- Test workspace switching with an invalid/stale cookie value (deleted membership) — should fall back to memberships[0], not error
- Test invite with `billing` role — should work end-to-end
- The `getWorkspaceRole()` function in impl.ts (broken for multi-tenant) is called in zero places in the new code — but do a `grep -rn 'getWorkspaceRole'` before shipping to ensure nothing new depends on it

---

## 10. Quick reference: key file paths

```
packages/domain/src/types.ts                           WorkspaceMemberRole
packages/database/src/supabase-adapter.ts              resolveOperatorAccessInSupabase, getUserWorkspacesFromSupabase
packages/database/src/impl.ts                          resolveOperatorWorkspaceAccess, getUserWorkspaces
apps/app/lib/settings-auth.ts                          requireSettingsAccess, requireAccessManagementAccess
apps/app/proxy.ts                                      Next.js proxy / auth middleware
apps/app/components/operator-sidebar.tsx               SidebarLogo, sidebar layout
apps/app/components/access-management-panel.tsx        Invite form, members list
apps/app/app/api/settings/access/invites/route.ts     POST invite
apps/app/app/api/settings/access/members/[userId]/    DELETE member
apps/app/app/api/workspaces/route.ts                   POST create workspace (has 1-per-user guard to lift)
supabase/migrations/20260322120000_initial_schema.sql  workspace_members table schema
supabase/migrations/20260322121000_rls.sql             RLS policies for workspace_members
supabase/migrations/20260415020000_jwt_workspace_claims.sql  JWT hook (injects workspace_id)
```
