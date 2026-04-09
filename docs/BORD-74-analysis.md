# BORD-74: Workspace Access Bootstrap Deadlock Analysis

## Current Flow (Sequence)

```
User signs in via Supabase Auth
         |
         v
proxy.ts (Next.js 16 proxy/middleware)
  - Only checks auth session (userId) for protected routes
  - If no userId -> redirect to /sign-in
  - If userId & on public page -> redirect to /
  - Does NOT check workspace membership at middleware level
         |
         v
Page-level guards (app-shell.tsx, app/page.tsx, settings-auth.ts)
  - Each protected page/shell calls resolveOperatorWorkspaceAccess()
  - If access.status !== "active" -> redirect("/pending-access")
         |
         v
resolveOperatorWorkspaceAccess() [packages/database/src/impl.ts:420]
  - If mock mode: always returns "active" (owner)
  - If Supabase mode: delegates to resolveOperatorAccessInSupabase()
         |
         v
resolveOperatorAccessInSupabase() [supabase-adapter.ts:1202-1305]
  1. readSingleWorkspace() - upserts/ensures default workspace exists
  2. readWorkspaceMembership() - checks if user already in workspace_members
     -> If yes: return { status: "active", role }
  3. Count workspace members
  4. Check email confirmed
     -> If not confirmed: return { status: "pending_access" }
  5. Check for matching pending invite (acceptMatchingInviteInSupabase)
     -> If found & accepted: return { status: "active" }
  6. Check canBootstrapEmail(email, memberCount)
     -> If yes: upsert member, audit log, return { status: "active" }
  7. FALLBACK: return { status: "pending_access", nextStep: diagnostic }
```

## Where canBootstrapEmail() Decides

```
canBootstrapEmail(email, memberCount) [supabase-adapter.ts:1185-1200]
  - If email is in WORKSPACE_BOOTSTRAP_ADMIN_EMAILS -> true
  - Else if WORKSPACE_BOOTSTRAP_ADMIN_EMAILS is empty
    AND resolveProvisioningMode() === "first_claim"
    AND memberCount === 0 -> true
  - Else -> false
```

## Where resolveProvisioningMode() Decides

```
resolveProvisioningMode() [supabase-adapter.ts:67-80]
  - If WORKSPACE_BOOTSTRAP_ADMIN_EMAILS has entries -> "allowlist"
  - Else if WORKSPACE_ALLOW_FIRST_CLAIM === "true" -> "first_claim"
  - Else -> "invite_only"
```

## THE BUG: Deadlock Scenario

Default .env values:
```
WORKSPACE_BOOTSTRAP_ADMIN_EMAILS=""   (empty)
WORKSPACE_ALLOW_FIRST_CLAIM="false"   (default)
```

With these defaults:
1. resolveProvisioningMode() returns "invite_only"
2. canBootstrapEmail() returns false (because mode is "invite_only", not "first_claim")
3. No members exist, no invites exist, no bootstrap emails configured
4. resolveOperatorAccessInSupabase falls through to final return
5. Returns { status: "pending_access", nextStep: "Workspace bootstrap is not configured..." }
6. User gets redirected to /pending-access
7. /pending-access page re-calls resolveOperatorWorkspaceAccess -> same result
8. **DEADLOCK**: No one can ever get access. There's no admin to invite anyone.

The nextStep message at line 1299-1300 correctly diagnoses this:
> "Workspace bootstrap is not configured. Add WORKSPACE_BOOTSTRAP_ADMIN_EMAILS
>  or temporarily enable WORKSPACE_ALLOW_FIRST_CLAIM before inviting operators."

But this message is only shown on the /pending-access page AFTER the user is stuck.

## Architecture Problems

### Problem 1: Provisioning side-effects inside route guard
The `resolveOperatorAccessInSupabase` function is called from EVERY page render
(via AppShell and page.tsx guards). It performs:
- Invite acceptance (write side-effect)
- Bootstrap member creation (write side-effect)
- Audit logging (write side-effect)

These provisioning operations should not be in the route resolution path.

### Problem 2: No "empty workspace" bootstrap health check
When workspace_members is empty AND provisioning mode is "invite_only", the
system is in an unrecoverable state. There's no pre-flight check or setup
redirect that catches this before the user hits the dead-end.

### Problem 3: /pending-access shown for config error, not just invite wait
The /pending-access page says "Ask an administrator to grant access" but there
IS no administrator. The page doesn't differentiate between:
  a) Genuinely waiting for an invite from an existing admin
  b) Bootstrap misconfiguration (no members, no bootstrap path)

### Problem 4: Multiple redundant access checks
- app/page.tsx calls resolveOperatorWorkspaceAccess (root page guard)
- app-shell.tsx calls resolveOperatorWorkspaceAccess (shell-level guard)
- settings-auth.ts calls resolveOperatorWorkspaceAccess (settings guard)
Each one performs the full DB roundtrip and potentially triggers side-effects.

## Call Sites That Trigger The Guard

1. `apps/app/app/page.tsx:13` - Root page, redirects to /pending-access
2. `apps/app/components/app-shell.tsx:57` - Every page using AppShell
3. `apps/app/lib/settings-auth.ts:17` - Settings server actions
4. `apps/app/app/pending-access/page.tsx:28` - Even /pending-access re-checks!

## Recommended Fix

### Phase 1: Fix the deadlock (immediate)

In `canBootstrapEmail()` (supabase-adapter.ts:1185-1200), change the logic so
that when memberCount === 0 AND no bootstrap emails are configured, the first
authenticated user with a confirmed email is auto-provisioned:

```typescript
const canBootstrapEmail = (email: string, memberCount: number) => {
  const normalizedEmail = normalizeEmail(email);
  const bootstrapEmails = splitEmailList(
    process.env.WORKSPACE_BOOTSTRAP_ADMIN_EMAILS,
  );

  if (bootstrapEmails.includes(normalizedEmail)) {
    return true;
  }

  const mode = resolveProvisioningMode();

  // First-claim mode: first user auto-claims
  if (bootstrapEmails.length === 0 && mode === "first_claim" && memberCount === 0) {
    return true;
  }

  // NEW: Empty workspace with invite_only + no bootstrap = also allow first claim
  // This prevents the deadlock where no one can ever get access
  if (bootstrapEmails.length === 0 && mode === "invite_only" && memberCount === 0) {
    return true;
  }

  return false;
};
```

OR more simply, change the condition to:
```typescript
return (
  bootstrapEmails.length === 0 &&
  memberCount === 0
);
```
When there are no members AND no allowlist, the first user should always be
able to claim regardless of WORKSPACE_ALLOW_FIRST_CLAIM.

### Phase 2: Separate claim/provisioning from route resolution

1. **Create a dedicated provisioning endpoint/action** (e.g., `claimWorkspace`
   server action) that handles the write side-effects:
   - Invite acceptance
   - Bootstrap member creation
   - Audit logging

2. **Make resolveOperatorAccessInSupabase read-only** - it should only CHECK
   status, not perform writes. The provisioning should happen:
   - On a /setup or /claim-workspace page that the user is redirected to
   - Via an explicit server action triggered by user interaction

3. **Add a bootstrap health invariant** - before redirecting to /pending-access,
   check if the system is in an unrecoverable state:
   ```
   if (memberCount === 0 && mode === "invite_only" && bootstrapEmails.length === 0) {
     redirect("/setup?reason=bootstrap-misconfigured")
   }
   ```

### Phase 3: Better /pending-access UX

1. Differentiate between "waiting for invite" and "misconfigured bootstrap"
2. When misconfigured, show actionable instructions (set env vars)
3. When workspace has no members, redirect to /setup instead of /pending-access

## Files Involved

| File | Role |
|------|------|
| `packages/database/src/supabase-adapter.ts` | Core logic: resolveProvisioningMode, canBootstrapEmail, resolveOperatorAccessInSupabase |
| `packages/database/src/impl.ts` | Facade: resolveOperatorWorkspaceAccess dispatches to supabase-adapter |
| `packages/domain/src/types.ts` | Types: OperatorAccessState, WorkspaceProvisioningMode |
| `apps/app/proxy.ts` | Middleware: auth session check only (no workspace check) |
| `apps/app/app/page.tsx` | Root page guard |
| `apps/app/components/app-shell.tsx` | Shell-level guard |
| `apps/app/app/pending-access/page.tsx` | Dead-end page |
| `apps/app/lib/settings-auth.ts` | Settings guard |
| `apps/app/.env.local` | Default config has WORKSPACE_ALLOW_FIRST_CLAIM="false" |

## Env Var Defaults (.env.example and .env.local)

Both files ship with:
```
WORKSPACE_BOOTSTRAP_ADMIN_EMAILS=""
WORKSPACE_ALLOW_FIRST_CLAIM="false"
```

This means a fresh deployment with these defaults will ALWAYS deadlock on the
first user sign-in. This is the root cause of BORD-74.
