# BORD-535 Transactional API + Webhooks Handoff — 2026-05-02

## Current state

The BORD-535 functional batch has been merged to `main`:

- PR #969 — `feat(api): add transactional template send endpoint`
  - Merge commit: `91f0e8629be662e3894c69aaf52cad447ef4fbb3`
  - Adds `POST /api/v1/template-sends` and the transactional template-send adapter.
- PR #972 — `feat(templates): add transactional receipt utility templates`
  - Merge commit: `fc35fe9b828a5b2f0e836ed39a3383aabf1a21a8`
  - Adds receipt-link and DOCUMENT-header utility templates plus planning guidance.
- PR #974 — `feat(webhooks): add inbound webhook configurator foundation`
  - Merge commit: `0675f0bca32649f78bd721f0a34ea39d82ef0bb8`
  - Adds inbound webhook migration, API route, Settings UI, docs, HMAC, dry-run/logging foundation.

A release cleanup PR was opened:

- PR #977 — `chore(release): bump to v0.15.2`
  - Branch: `release/bord535-v0.15.2`
  - Local current commit after merge-conflict resolution: `0c22444`
  - URL: `https://github.com/GBVAI/switchbord/pull/977`
  - It bumps root `package.json` to `0.15.2`, adds `CHANGELOG.md` section, and adds `apps/web/content/changelog/v0.15.2.mdx`.

## Important release note

When PR #977 was first opened, `origin/main` advanced with PR #973 (`v0.15.1`) and PR #976. I merged `origin/main` into `release/bord535-v0.15.2`, resolved conflicts by keeping:

- `package.json` version: `0.15.2`
- `CHANGELOG.md`: both `v0.15.2` and upstream `v0.15.1` sections, with `v0.15.2` above `v0.15.1`
- upstream `apps/web/content/changelog/v0.15.1.mdx`
- new `apps/web/content/changelog/v0.15.2.mdx`

Local verification after conflict resolution:

- `pnpm release:hygiene` — passed
- `pnpm lint` — passed
- `pnpm --filter @repo/database typecheck` — passed
- `pnpm --filter api typecheck` — passed
- `pnpm --filter app typecheck` — initially failed before `pnpm install --frozen-lockfile`, then passed after install restored Dexie/fake-indexeddb deps
- `pnpm --filter docs docs:hygiene` — passed

PR #977 CI was pending at the time of this handoff. Check before merging:

```bash
cd /root/switchbord
gh pr checks 977 --repo GBVAI/switchbord
gh pr view 977 --repo GBVAI/switchbord --json state,mergeStateStatus,statusCheckRollup
```

If green, merge #977:

```bash
gh pr merge 977 --squash --delete-branch --repo GBVAI/switchbord
git checkout main
git pull --ff-only origin main
pnpm release:hygiene
```

Then tag if appropriate per release policy:

```bash
pnpm release:tag:push
```

## Migration still needs production application

PR #974 added:

- `supabase/migrations/20260502000000_inbound_webhooks.sql`

After PR #977 merges (or immediately if code is already in prod), apply migration to linked Supabase production/project:

```bash
cd /root/switchbord
git checkout main
git pull --ff-only origin main
supabase db push --linked
```

Then verify schema state directly if the push says migrations are already recorded.

## Linear follow-up issues created

I created follow-up Linear children under the existing BORD-535 project/epic:

- BORD-546 — Harden inbound webhook auth contract: remove raw secret transmission
  - https://linear.app/gbvai/issue/BORD-546/harden-inbound-webhook-auth-contract-remove-raw-secret-transmission
- BORD-547 — Build full webhook mapping builder UI with typed templates and test runner
  - https://linear.app/gbvai/issue/BORD-547/build-full-webhook-mapping-builder-ui-with-typed-templates-and-test
- BORD-548 — Document transactional template API and webhook end-to-end integration guides
  - https://linear.app/gbvai/issue/BORD-548/document-transactional-template-api-and-webhook-end-to-end-integration
- BORD-549 — Add outbound webhook subscriptions and delivery logs
  - https://linear.app/gbvai/issue/BORD-549/add-outbound-webhook-subscriptions-and-delivery-logs
- BORD-550 — Add production webhook observability and rollout controls
  - https://linear.app/gbvai/issue/BORD-550/add-production-webhook-observability-and-rollout-controls

## Deep plan created

Created local plan:

- `/root/switchbord/planning/design/2026-05-02-webhooks-ui-and-docs-deep-plan.md`

This plan goes deep on:

- HMAC-only webhook auth contract
- typed webhook mapping wizard
- settings dry-run test runner
- transactional template API docs
- inbound webhook docs
- observability and kill switches
- outbound webhook subscriptions

This file is currently uncommitted on branch `release/bord535-v0.15.2` unless committed after this handoff.

## Caveats / decisions to remember

1. BORD-535 foundation currently accepts raw webhook secret in `X-Switchbord-Webhook-Secret`, not query string. This was accepted for foundation after review, but BORD-546 should remove raw secret transmission entirely.
2. Webhook run logs intentionally store sanitized diagnostics only: redacted headers, payload shape metadata, mapped keys, message/conversation ids. Do not reintroduce raw payload logging.
3. Invalid signatures do not reserve verified idempotency keys; preserve that invariant.
4. Transactional API and webhook automation block MARKETING templates by default. Keep this default unless user explicitly changes policy.
5. Settings UI is a foundation and still uses JSON mapping. BORD-547 should replace this with a guided template-variable mapper.
6. Do not run `vercel deploy`; push to git and inspect Vercel/GitHub.
7. Git identity must remain `Max Lenarciak <max@lenarciak.net>`.

## Suggested next steps

1. Finish PR #977: wait for checks, merge, pull main.
2. Apply Supabase migration.
3. Commit the handoff/deep-plan docs if desired, or keep them local if not intended for repo.
4. Move completed Linear BORD-535 children BORD-536 through BORD-545 to Done if not already done.
5. Begin BORD-546 and BORD-547 as the highest-priority hardening/productization tasks.
