# Alpha WhatsApp Template Set (BORD-196)

This directory holds the reference payloads for the minimum alpha WhatsApp
template set shipped against WABA `1265675975158561` via the Meta Graph API
(v25.0) endpoint `POST /{waba_id}/message_templates`.

## Set (5 templates × 2 locales = 10 submissions)

| Template              | Category       | Variables    | Buttons                     | Locales     |
| --------------------- | -------------- | ------------ | --------------------------- | ----------- |
| otp_login_code        | AUTHENTICATION | {{1}} (code) | OTP COPY_CODE               | en_US, it   |
| account_notification  | UTILITY        | {{1}}, {{2}} | —                           | en_US, it   |
| appointment_reminder  | UTILITY        | {{1}}, {{2}} | —                           | en_US, it   |
| reengagement_opt_in   | MARKETING      | {{1}}        | QUICK_REPLY Yes/No (Sì/No)  | en_US, it   |
| opt_out_confirmed     | UTILITY        | none         | —                           | en_US, it   |

## Files

Each `*.json` file is the exact body POSTed to Meta (no secrets).
Exception: `welcome_destination.en_US.json` and `welcome_destination.it.json`
contain the placeholder `+39 06 XXXX XXXX` instead of the real business line,
which was removed from this open-source repo. Replace it with the real number
before resubmitting either template.
`submission-log.json` contains the per-template Meta responses
(`id`, `status`, `category`) captured at submission time.

## Review timeline (per Meta)

- AUTHENTICATION and UTILITY: typically 1–24h (AUTH often immediate-APPROVED).
- MARKETING: up to 48h.

Approvals/rejections flow back through the existing webhook pipeline; the
local `templates` table is refreshed automatically via
`syncTemplatesFromMetaInSupabase` (see `packages/database/src/adapters/templates.ts`).
A manual sync can be triggered post-merge for immediacy.

## Pitfalls encoded in these payloads

- AUTH template has NO custom body text; `add_security_recommendation: true`
  tells Meta to auto-generate the body.
- No body starts or ends with a placeholder.
- Adjacent placeholders are always separated by static text.
- Every component with `{{n}}` includes an `example.body_text` array.
- Categories are UPPERCASE.
- Names are `lowercase_snake_case`.

## How these were submitted

Submission was done once via a throwaway Python script that reads the token
from `/tmp/meta_token.txt` (workspace vault-stored, not committed) and POSTs
each payload. Re-running is safe only if you bump template names — Meta
rejects duplicate `(name, language)` pairs.
