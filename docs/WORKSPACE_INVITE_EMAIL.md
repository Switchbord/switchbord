# Workspace invite emails

Switchbord sends workspace member invitations through the Resend API via the
`@repo/email` package. This document covers the **app-level invite flow only**
— Supabase Auth email (signup confirmation, password recovery, magic link) is
separate and documented in [SUPABASE_AUTH_EMAIL.md](./SUPABASE_AUTH_EMAIL.md).

Wired up in BORD-275 / BORD-341. Helper: `sendInviteEmail` in
[`packages/email/src/send.ts`](../packages/email/src/send.ts).
Caller: `createWorkspaceInviteInSupabase` and `resendWorkspaceInviteInSupabase`
in [`packages/database/src/adapters/members.ts`](../packages/database/src/adapters/members.ts).

## Required environment variables

These are read at **send time** (lazy), not at module load — env changes in
tests or at deploy time are honored without a rebuild.

| Variable | Scope | Default | Notes |
|----------|-------|---------|-------|
| `RESEND_API_KEY` | Required for sending | — | Throws `RESEND_API_KEY not set` at the first send attempt if missing. The build does not require it. |
| `RESEND_FROM_EMAIL` | Optional | `info@switchbord.ai` | Sender address. Must be a verified Resend domain or sender for production sends. |
| `NEXT_PUBLIC_APP_URL` | Required for production | `http://localhost:3000` | Base URL used to build the `inviteUrl` that points at `/invite/{inviteId}`. Set per-environment on all three Vercel projects (web / app / api) so the email links a recipient back to the right host. |
| `RESEND_MANAGEMENT_KEY` | Management API only | — | Used for domain / webhook administration via Resend's Management API. **Never** for sending — that's `RESEND_API_KEY`. |

### Per-environment expectations

| Environment | `RESEND_API_KEY` | `RESEND_FROM_EMAIL` | `NEXT_PUBLIC_APP_URL` |
|-------------|------------------|---------------------|-----------------------|
| Local dev   | Optional (skip the send) | `onboarding@resend.dev` (sandbox) or unset | `http://localhost:3000` |
| Preview     | Set to a real test key | `info@switchbord.ai` once the domain is verified, else `onboarding@resend.dev` | Vercel preview URL or `https://app.switchbord.ai` |
| Production  | **Required.** Set to the production Resend key | `info@switchbord.ai` (or `noreply@switchbord.ai`) | `https://app.switchbord.ai` |

`RESEND_API_KEY` and `RESEND_FROM_EMAIL` must be configured on **all three
Vercel projects** (`switchbord-web`, `switchbord-app`, `switchbord-api`)
because the invite send path runs from the workspace member management
endpoints in `apps/app`, but the same `@repo/email` package is imported by
`apps/api` for other transactional flows (e.g. support inbox replies).

## Send result contract

`sendInviteEmail` never throws. It returns a discriminated union:

```ts
type SendResult = { id: string } | { error: string };
```

The members adapter branches on the discriminant and persists the outcome
to the `workspace_invites` row:

| Send result | `email_provider_id` | `email_status` | `email_sent_at` | `email_last_error` |
|-------------|--------------------:|---------------:|----------------:|-------------------:|
| `{ id }`    | The Resend message id | `"queued"` | `nowIso()` | `null` |
| `{ error }` | `null` | `"send_failed"` | `null` | The error string |

These columns drive the delivery-status badge in the workspace settings UI
and are also surfaced through `getWorkspaceAccessSettingsFromSupabase` so
the API response includes the per-invite status.

A send failure is **never** propagated as a thrown error — the invite row
is still persisted, the audit log still records the create / resend event,
and the API still returns the workspace access settings so the UI can
render the failure badge. A `console.warn` is emitted with the prefix
`[sendInviteEmail] Failed to send invite email:` (or `Failed to resend
invite email:` for the resend path).

## Inviter name resolution

The email's `inviterName` is resolved from the actor's Supabase Auth user
record via `admin.auth.admin.getUserById`, with the following fallback
chain:

1. `user.user_metadata.full_name`
2. `user.user_metadata.name`
3. `user.email`
4. The `actorUserId` itself (last resort, if auth lookup fails)

This matches the resolution in `resolveInviterName` (members.ts).

## Resending an invite

Each pending workspace invite can be resent via the resend endpoint
([`apps/app/app/api/workspace/members/invites/[inviteId]/resend/route.ts`](../apps/app/app/api/workspace/members/invites/[inviteId]/resend/route.ts)),
which calls `resendWorkspaceInviteInSupabase`. The resend:

1. Verifies the invite exists and is in `pending` status (throws
   `invite_not_pending` otherwise).
2. Resets `expires_at` to 14 days from now and bumps `updated_at`.
3. Calls `sendInviteEmail` with the same payload shape as create.
4. Persists the send outcome to the same `email_*` columns (overwriting
   the previous attempt's status).
5. Records a `workspace.invite.resent` audit-log entry.

The invite UI exposes "Resend" as an action on each pending invite. There
is no rate limit at the adapter layer — rate-limiting is enforced by the
HTTP route's auth + workspace-role checks plus Resend's upstream account
limits.

## Verification checklist

Before shipping invite-flow changes to production:

- [ ] `RESEND_API_KEY` is set on all three Vercel projects (Production and
  Preview env).
- [ ] `RESEND_FROM_EMAIL` is set to `info@switchbord.ai` (or whatever the
  current verified domain sender is).
- [ ] The Resend domain is verified for the `RESEND_FROM_EMAIL` address.
  Without verification, sends will succeed in the sandbox (`onboarding@resend.dev`)
  but be rejected when sent from a custom domain.
- [ ] `NEXT_PUBLIC_APP_URL` matches the actual app URL recipients should
  land on — `inviteUrl` is built from this.
- [ ] Manual QA: invite a real email through the workspace settings UI,
  confirm Resend's dashboard shows the message, click through the link,
  confirm the invite acceptance flow lands on `/invite/{inviteId}`.
- [ ] Failure-mode QA: temporarily set an invalid `RESEND_API_KEY` and
  confirm the UI surfaces a "send failed" badge on the invite row
  (the API does not 500).

## Related

- `@repo/email` package: [`packages/email`](../packages/email).
- Resend client wiring: [`packages/email/src/client.ts`](../packages/email/src/client.ts).
- Email template: [`packages/email/src/templates/invite-email.tsx`](../packages/email/src/templates/invite-email.tsx).
- Adapter implementations: [`packages/database/src/adapters/members.ts`](../packages/database/src/adapters/members.ts)
  (`createWorkspaceInviteInSupabase`, `resendWorkspaceInviteInSupabase`).
- Adapter tests: [`packages/database/src/adapters/members.test.ts`](../packages/database/src/adapters/members.test.ts).
- Linear: BORD-275 (member management foundation), BORD-293 (`@repo/email`
  scaffold), BORD-341 (this wire-up).
