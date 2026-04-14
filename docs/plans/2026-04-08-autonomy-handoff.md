# Switchbord Autonomous Execution Handoff

Status: active autonomous execution while user is away.

Heartbeat:
- cron job `switchbord-autonomy-heartbeat` created
- job id: `36f06dcaa6c9`
- cadence: every 30 minutes
- purpose: continue safe delegated microsteps on lint and then alpha-readiness execution in Linear while user is away

Operating posture:
- prefer subagents for microsteps to preserve controller context
- revert aggressively if a microstep destabilizes the repo
- document every safe decision in repo docs/plans and Linear
- optimize for tasteful, safe, reversible development

Current architecture decisions in force:
- `apps/web`, `apps/app`, `apps/api`: Vercel for current alpha posture
- `apps/worker`: Railway
- Supabase: Postgres/Auth/Storage/Realtime
- `apps/control-plane` removed from repo 2026-04-09 (was not part of hosted alpha contract)

Current branch baseline:
- B1 committed: `aac3946 feat(database): add generated Supabase type workflow`
- Earlier alpha commits already landed before this handoff document

Verified good state before autonomous lint work:
- `pnpm --filter @repo/database typecheck` passes
- `pnpm docs:lint` passes
- worker smoke via timeout-wrapped `pnpm --filter worker start` passes
- repo-wide `pnpm lint` still blocked by:
  - `apps/app/components/inbox-workspace.tsx`
  - `packages/database/src/supabase-adapter.ts`

Safe lint strategy learned so far:
1. land inbox realtime explicit-any fix first, alone
2. in supabase-adapter, replace only straightforward `SupabaseClient<any>` parameters in very small batches
3. do not mix helper redesign with broad mechanical replacement
4. leave `countRows` until last
5. rerun verification after every microstep
6. revert immediately if parse/typecheck degrades
7. delegated broad replacements in `supabase-adapter.ts` have repeatedly proven risky; future adapter work should use even smaller, hand-verified contiguous slices and restore immediately on truncation or parse drift

Path B1 learning:
- generated `packages/database/types.generated.ts` + stable wrapper `packages/database/types.ts` is the right database typing direction
- broad mechanical refactors in `supabase-adapter.ts` can easily destabilize the file; must proceed in small slices
- Linear issue tracking this work: `BORD-82`

Autonomous next steps:
- finish repo-wide lint via delegated microsteps
- then continue alpha issues from Linear with same safe/delegated process
- keep this document updated if strategy or major blockers change
