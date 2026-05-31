# Supabase Auth email delivery

Switchbord uses Supabase Auth for signup confirmation, password recovery, magic link, and email-change verification. App-level workspace invitations are separate and are still sent by `@repo/email` through the Resend API — see [WORKSPACE_INVITE_EMAIL.md](./WORKSPACE_INVITE_EMAIL.md).

## Current app callback contract

The app callback supports Supabase PKCE/token-hash email links:

```text
https://app.switchbord.ai/auth/callback?token_hash={{ .TokenHash }}&type=<otp-type>&redirect_to=<Supabase RedirectTo>

Password recovery is the exception and uses `next=/update-password` directly because the reset form is the fixed destination.
```

Supported `type` values come from `@supabase/auth-js` `EmailOtpType`:

- `signup`
- `invite`
- `magiclink`
- `recovery`
- `email_change`
- `email`

Use `signup` for signup confirmation templates. Do not use Supabase's default `{{ .ConfirmationURL }}` templates for the app router flow; those can produce implicit/hash-fragment sessions that the server callback cannot see.

## Sender and SMTP

Production sender:

```text
info@switchbord.ai
```

Hosted Supabase Auth should send via Resend custom SMTP:

```text
Host: smtp.resend.com
Port: 465
Username: resend
Password: RESEND_API_KEY
Sender email: info@switchbord.ai
Sender name: Switchbord
```

Disable link/click tracking for auth email in Resend if it is enabled. Auth links are one-time tokens and link rewriting or scanner prefetch can break the flow.

## Templates

Local templates live in `supabase/templates/` and are referenced from `supabase/config.toml` for local Supabase development.

Each template uses the Switchbord wordmark from the app public assets:

```html
<img src="{{ .SiteURL }}/switchbord_wordmark_transparent_white.png" alt="Switchbord" />
```

For hosted Supabase, apply the same template content through the Management API script:

```bash
cd /root/switchbord
RESEND_API_KEY=... \
RESEND_FROM_EMAIL=info@switchbord.ai \
node scripts/configure-supabase-auth-email.mjs --apply
```

Dry-run without modifying Supabase:

```bash
node scripts/configure-supabase-auth-email.mjs
```

The script reads the Supabase access token from `SUPABASE_ACCESS_TOKEN`, `/root/.supabase/access-token`, or the user's Supabase CLI token file.

## Template link mapping

- Confirmation: `/auth/callback?token_hash={{ .TokenHash }}&type=signup&redirect_to={{ .RedirectTo }}`
- Recovery: `/auth/callback?token_hash={{ .TokenHash }}&type=recovery&next=/update-password`
- Magic link: `/auth/callback?token_hash={{ .TokenHash }}&type=magiclink&redirect_to={{ .RedirectTo }}`
- Supabase Auth invite: `/auth/callback?token_hash={{ .TokenHash }}&type=invite&redirect_to={{ .RedirectTo }}`
- Email change: `/auth/callback?token_hash={{ .TokenHash }}&type=email_change&redirect_to={{ .RedirectTo }}`

Switchbord workspace invites do not use Supabase Auth invites. They link to `/invite/{workspace_invites.id}` and are delivered by `@repo/email`.

## Verification checklist

1. `supabase --version` is current enough for `config push` and linked to `jazlpcbhkjtsbxeevesq`.
2. Run script dry-run and confirm no template uses `{{ .ConfirmationURL }}`.
3. Apply with `--apply` using a valid Supabase Management API token and `RESEND_API_KEY`.
4. Send one test for each enabled flow:
   - signup confirmation
   - password reset
   - magic link, if enabled
   - email change, if enabled
5. Confirm each link lands on `https://app.switchbord.ai/auth/callback` and then redirects to the expected app page.
