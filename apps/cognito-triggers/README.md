# cognito-triggers

One Lambda (`sb12-cognito-triggers`) for every trigger of the Cognito user pool `sb12-users`
(AUTH wave 3, ADR `impl/adr/auth.md` §3.6). Dark until the pool exists and `AUTH_BACKEND=cognito`.

| Trigger source | Behaviour |
|---|---|
| `UserMigration_Authentication` | identity `migrate` (bcrypt check on the server) → `CONFIRMED` user with `custom:uid` = legacy `auth.users.id` |
| `UserMigration_ForgotPassword` | identity `lookup` → same attributes, reset code follows |
| `PreSignUp_SignUp` | requires a UUID `custom:uid`; identity `signup-check {email, uid}` must allow both (no `auth.users` row has that email or that id); never auto-confirms |
| `PreSignUp_AdminCreateUser` / `_ExternalProvider` | allowed / rejected |
| `PostConfirmation_ConfirmSignUp` | identity `provision` (creates the `auth.users` row); throws on `conflict` (the uid belongs to another email) |
| `TokenGeneration_*` (V2_0) | `uid` + `role` on ID and access token, `sb_*` profile claims on the access token; `_Authentication` also repairs the row (best effort, 1.5 s) |
| `CustomMessage_SignUp` / `_ResendCode` / `_ForgotPassword` | `supabase/templates/{confirmation,recovery}.html`, bundled at build time |

Every failure throws the same `Request rejected` error. Each invocation logs one JSON line,
`{"triggerSource","outcome"}`, and nothing else.

## Runtime contract (Terraform, PR E)
- Runtime `nodejs22.x`, `arm64`, handler **`index.handler`** (CommonJS, AWS SDK from the runtime).
- Env: `SB_IDENTITY_ENDPOINT` (https URL of `/api/internal/cognito/identity`),
  `SB_IDENTITY_SECRET_ARN` (secret `sb12/cognito/identity`), `SITE_URL` (app origin).
- Secret JSON: `{"hmacSecret": "<at least 32 bytes>", "vercelProtectionBypass": "<optional>"}`.
  Cached per container, dropped after a 401.
- Needs `secretsmanager:GetSecretValue` on that secret only.

## Build
`pnpm --filter cognito-triggers build` → `apps/cognito-triggers/dist/cognito-triggers.zip`
(esbuild bundle; stored zip with fixed timestamps; prints its sha256; same bytes on every machine).
