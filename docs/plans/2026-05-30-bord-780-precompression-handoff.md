# BORD-780 P2-A — Pre-Compression Handoff (2026-05-30)

> **Update 2026-05-30 18:00 UTC (post-rebase):** Resolution executed. PR #1353 closed. New PR opened on `feat/inbox-cache-bord-780-livequery-v2` → **#1379**. Rebase landed onto v0.16.57 (main moved one more commit, #1376 CTWA attribution card restore). Adversarial review against the rebased diff verdict: **SHIP**, zero BLOCKER/HIGH/MEDIUM findings. Gates green: 955/957 tests, 0 lint errors, release:hygiene PASS. BORD-780 Linear state moved to **In Progress**. CI completing as of writing — only the `verify` job still in flight. Next step is Vercel preview validation per §5.4 below.
>
> The rest of this document captures the conflict-shape analysis as it stood pre-rebase. It is preserved for audit; the actual resolution is recorded in #1379's description, the commits `7da95b5c` (Phase 1) + `d42b3822` (adversarial-review fixes squashed), and the BORD-780 Linear comment dated 2026-05-30.

**Status of this doc:** supersedes `2026-05-27-bord-780-handoff.md` (filed in PR #1369). Main has moved another 8 commits since that handoff was written, including TWO new commits that touch `inbox-workspace.tsx` (`#1373` perf virtualize + `#1371` perf memoize bubbles) AND ONE that touches `use-conversation-cache-effect.ts` (`#1372` perf instrument). The merge conflict has GROWN from a single 12-line zone to a 79-line zone PLUS a now-auto-merged-but-needs-review change in the selection-effect.

**Why this handoff exists:** I'm preparing for context compression. Whoever resumes this work — me in a fresh session, or another agent — needs everything below to pick up cleanly.

---

## 1. One-paragraph summary

PR #1353 ships **Phase 1** of [BORD-780](https://linear.app/gbvai/issue/BORD-780): a Dexie liveQuery subscription that replaces the React-state copy of `Conversation.messages` in the thread pane, behind a `NEXT_PUBLIC_INBOX_LIVE_QUERY` kill switch (default OFF). The PR has been open since 2026-05-24 awaiting Vercel preview validation. Main has moved 23 commits / +5 versions ahead since then (v0.16.40 → v0.16.55). The branch is now mergeable=dirty with a substantial conflict on `inbox-workspace.tsx` due to recent perf work (#1360, #1371, #1373) that also touched the thread-pane render site. The conflict resolution is mechanically routine but the blast radius has tripled compared to the original handoff. **No DB changes. No worker changes. No Dexie schema bump.**

---

## 2. PR registry — what's open, what's where

| PR | Branch | Purpose | State |
|---|---|---|---|
| [#1352](https://github.com/Switchbord/switchbord/pull/1352) | `plan/bord-780-liveQuery` | Implementation plan markdown | **Open** (also still unmerged — verify if it should be merged) |
| [#1353](https://github.com/Switchbord/switchbord/pull/1353) | `feat/inbox-cache-bord-780-livequery` | Phase 1 implementation, 2 commits, +1493/-11 across 14 files | **Open, dirty** — needs rebase before merge |
| [#1369](https://github.com/Switchbord/switchbord/pull/1369) | `docs/bord-780-handoff` | First handoff doc (filed 2026-05-27) | **Open** — supersede by THIS doc, or merge as-is and let this PR add the update |

**Decision needed on resumption:** decide whether to (a) close #1369 + this PR superseding it, or (b) merge #1369 first then file this as a new doc PR. My recommendation: (a) — close #1369, supersede with this PR. The 2026-05-27 doc is stale on the conflict description.

---

## 3. State of main vs the branch

### Branch head: `7023508a` (commit on `feat/inbox-cache-bord-780-livequery`)
- `bd8c80d5` — Phase 1 implementation
- `7023508a` — adversarial review fixes (BLOCKER lint regression + HIGH missing deleteMessages test)

### Main head: `ce60beb4` (v0.16.55), 23 commits ahead of branch's fork point

Commits since fork-point that **touch BORD-780 files**:

| Commit | PR | File(s) | Impact |
|---|---|---|---|
| `e9aa0aef` | #1360 | `inbox-workspace.tsx` (+52/-30) | Moved flat/groups/lightbox into `selectedMessageRenderModel` useMemo. **Conflicts with BORD-780**. |
| `ee8f838a` | #1371 | `inbox-workspace.tsx` (+24/-16) | Memoized message bubbles. May overlap render-site changes. |
| `187273f2` | #1372 | `use-conversation-cache-effect.ts` (+71/-21), `inbox-workspace.tsx` (+28/-11) | Instrumented sync timing. Modified the EXACT functions where BORD-780 added flag-gated skips. **Auto-merged but needs manual review**. |
| `76af0005` | #1373 | `inbox-workspace.tsx` (+115/-133) | **Virtualized the thread pane** with `<Virtuoso>`. Completely replaced the `ScrollArea + groups.map` shape that BORD-780's diff still has. **Major conflict expansion**. |

Other commits since fork (no BORD-780 impact):
- `c1b787b4` Vercel Analytics client wrapper fix (#1365)
- `eb216bc6` Vercel Web Analytics enable (#1364)
- `b971e999` GB-Agent connection test repair
- `8f330b3c` empty body for template sends fix
- `83ce269d` fingerprint defer-until-idle (#1361) — separate file
- `1ff416a5` reengage2 button fallbacks
- `1b3bde98` campaigns negative button replies
- `6f3c204f`/`003bc21f` button routing allowlist updates
- `f850ae81` campaign template body render
- `af46b6a4` template version perf rollups BORD-761 (#1357)
- `f858ba03` template send attribution BORD-760 (#1356)
- `64fb692f` template lifecycle events BORD-759 (#1355)
- `d579ae5f` date pills + template header media
- `f39396c2` 23505 dup-key log noise reduction (#1370)
- `187273f2`/`ee8f838a`/`76af0005` already accounted above
- `c1b787b4`/`ce60beb4` Sentry/observability hardening

### Version drift
- Branch is at `0.16.40` (per `apps/app/package.json` at fork point).
- Main is at `0.16.55`. Per project convention: chore/fix/docs PRs do NOT bump version; only feature/release PRs do. BORD-780 is `feat`, so version may bump on merge — but since it's behind a kill switch with default OFF, treat as a feature-toggle release and follow whatever the user's preferred bump cadence is. **Defer version bump call to the user.**

---

## 4. The merge conflict — current shape

### Zone 1: `apps/app/components/inbox-workspace.tsx` (line 4290 on main, was ~4257 at first handoff)

**One conflict region, 79 lines.** Test-rebase ran cleanly except for this zone.

**HEAD side (main, virtualized):**
```ts
{(() => {
  const renderModel = selectedMessageRenderModel;
  if (!renderModel) return null;
  const renderItems = renderModel.items;
  const lightboxItems = renderModel.lightboxItems;
  const lightboxIndex = lightboxMessageId
    ? lightboxItems.findIndex((m) => m.id === lightboxMessageId)
    : -1;
  return (
    <>
      <Virtuoso
        ref={messageVirtuosoRef}
        className="h-full"
        data={renderItems}
        followOutput="smooth"
        increaseViewportBy={{ top: 800, bottom: 800 }}
        initialTopMostItemIndex={Math.max(0, renderItems.length - 1)}
        itemContent={(index, item) => {
          // ... date-separator / group / message branches ...
        }}
      />
      {/* lightbox UI ... */}
    </>
  );
})()}
```

**bd8c80d5 side (my BORD-780 branch, legacy ScrollArea):**
```ts
<ScrollArea className="h-full">
  <div className="space-y-1 p-5">
    {selectedConversation.attribution?.provider === "meta_whatsapp_cloud" ? (
      <CtwaAttributionCard ... />
    ) : null}
    {(() => {
      const flat = threadMessages.map(withLocalMessageMetadata);
      const groups = groupMessages(flat);
      // ... legacy groups.map render ...
    })()}
  </div>
</ScrollArea>
```

### Resolution

**TAKE MAIN ENTIRELY at the render site.** My inline IIFE / ScrollArea code is fully obsolete — main moved to Virtuoso. The ONLY thing I need to preserve is that `selectedMessageRenderModel`'s INPUT comes from `threadMessages`, not `selectedConversation.messages`.

Main's current `selectedMessageRenderModel` at line 1554:
```ts
const selectedMessageRenderModel = useMemo(() => {
  if (!selectedConversation) return null;
  const startedAt = getInboxPerformanceNow();
  const model = buildMessageRenderModel(
    selectedConversation.messages.map(withLocalMessageMetadata),  // ← MUST CHANGE
    { sameRun },
  );
  captureInboxPerformance("inbox_render_model", {
    phase: "selected_thread",
    duration_ms: Math.round(getInboxPerformanceNow() - startedAt),
    message_count_bucket: bucketInboxPerformanceCount(
      selectedConversation.messages.length,  // ← MUST CHANGE
    ),
  });
  return model;
}, [
  selectedConversation?.id,
  selectedConversation?.messages,  // ← MUST CHANGE dep
  // ...rest of deps
]);
```

Required edits:
1. Line 1558: `selectedConversation.messages.map(...)` → `threadMessages.map(...)`
2. Line 1565: `selectedConversation.messages.length` → `threadMessages.length`
3. Dep array line ~1571: replace `selectedConversation?.messages` with `threadMessages`.

Plus, the `threadMessages` derivation block from my Phase 1 PR (declared right after `selectedConversationAssigneeIds`) needs to be re-applied at line ~1543 on the rebased branch — it was preserved by the rebase's first hunk but may need rebase-aware re-positioning.

### Zone 2: `apps/app/components/inbox/use-conversation-cache-effect.ts` (auto-merged, but VERIFY)

#1372 added `getInboxPerformanceNow`/`captureInboxPerformance` imports and refactored `nowMs` + `fetchSelectedThreadMessages` to capture per-phase timings. The auto-merge happened cleanly, but my Phase 1 PR added flag-gated `if (!flags.liveQuery)` skips at TWO sites in the same file:

1. **Cache-hit applyRef call** (around line 290 pre-rebase) — wrapped in `if (!flags.liveQuery)`.
2. **Post-sync re-read applyRef call** (around line 327 pre-rebase) — gated via the `if (...) condition` predicate at the block's top: `cachedMessages !== null && !flags.liveQuery`.

After auto-merge, manually verify:
- Both `!flags.liveQuery` gates are still present.
- They didn't end up wrapping the new `captureInboxPerformance` calls (which should ALWAYS fire, regardless of the flag — they're observability, not behavior).
- The flag-shape fix in the test file's `getInboxCacheFlagsMock` default (`liveQuery: false`) still applies.

If `flags.liveQuery` isn't visible at those sites post-rebase, the `flags = getInboxCacheFlags()` call at line 246 of the original file must still be in scope. #1372 didn't touch that block per the diff, so it should be fine.

### Zone 3: other inbox-workspace.tsx swap sites — likely fine

The other 3 swap sites my PR touched:
- Line ~1834 (Margaret context preview) — `messagesPreview: threadMessages.slice(-6).map(...)`
- Line ~1842 (Margaret context count) — `messageCount: threadMessages.length`
- Line ~4131 (`<GbAgentDraftRunAction messages={threadMessages}>`)

None of these likely conflict — they're in stable code regions. Verify after rebase by `grep -n "threadMessages\|selectedConversation.messages" apps/app/components/inbox-workspace.tsx` and confirming the right side won everywhere.

---

## 5. Recommended next steps (sequenced)

### 5.1 Decide rebase strategy

Two options:

**Option A: rebase + push to `-v2` branch** (force-push policy-blocked, so this is the only mechanical option for the same branch name).
- Pro: preserves the 2-commit history (Phase 1 + adversarial fixes).
- Con: two rebases when commits are large; conflict resolution lands inside the first cherry-pick.

**Option B: cherry-pick + squash to `-v2` branch.**
- Pro: cleaner single-commit history; one shot at conflict resolution.
- Con: loses the audit trail of the adversarial review as a separate commit.

**My recommendation: Option A.** The adversarial-fixes commit is a real second pass and the bisect history matters if Phase 2 ever needs to root-cause a regression to a specific Phase 1 change.

### 5.2 Execute the rebase

```bash
# From a fresh worktree off origin/main (currently ce60beb4 v0.16.55):
cd /root/switchbord
git fetch origin
git worktree add -b feat/inbox-cache-bord-780-livequery-v2 /root/sb2-bord-780-v2 origin/main

cd /root/sb2-bord-780-v2

# Fetch the existing branch so we can cherry-pick from it.
git fetch origin feat/inbox-cache-bord-780-livequery

# Cherry-pick the Phase 1 commit — WILL CONFLICT (1 zone, ~79 lines).
git cherry-pick bd8c80d5

# Resolve per §4 above:
#   1. apps/app/components/inbox-workspace.tsx line ~4290 — take main entirely.
#   2. apps/app/components/inbox-workspace.tsx line ~1558 — change buildMessageRenderModel input to threadMessages.
#   3. Verify the threadMessages derivation block is still present at ~line 1543.
git status  # confirm only inbox-workspace.tsx is conflicted
$EDITOR apps/app/components/inbox-workspace.tsx
git add apps/app/components/inbox-workspace.tsx
git cherry-pick --continue

# Cherry-pick the adversarial-fixes commit — should apply cleanly.
git cherry-pick 7023508a

# Verify all gates.
pnpm install --no-frozen-lockfile
pnpm --filter app typecheck                           # PASS
pnpm --filter app test --run                          # expect 881+ passing (was 881 at v0.16.40; main has added tests for #1371/#1372/#1373)
pnpm lint                                             # 0 errors (lint regression fix from adversarial review applies)
pnpm release:hygiene                                  # PASS for v0.16.55

# Push.
git push -u origin feat/inbox-cache-bord-780-livequery-v2

# Open new PR.
gh pr create --base main --head feat/inbox-cache-bord-780-livequery-v2 \
  --title 'feat(inbox-cache): BORD-780 P2-A Dexie liveQuery thread pane (behind kill switch) — v2' \
  --body '<body from PR #1353 verbatim + rebase notes pointing at this handoff>'

# Close #1353.
gh pr close 1353 --comment 'Superseded by #<new> after rebase onto v0.16.55. See docs/plans/2026-05-30-bord-780-precompression-handoff.md.'
```

### 5.3 Sanity-check the rebase landed correctly

Beyond the gates:

```bash
# Confirm threadMessages is read from at the right sites:
grep -n "threadMessages\b" apps/app/components/inbox-workspace.tsx | head -20
#   Expected: declaration site (~1543) + selectedMessageRenderModel input (~1558) + Margaret context (~1834) + GbAgentDraftRunAction (~4131).

# Confirm flag-gated skips are still in place:
grep -n "!flags.liveQuery" apps/app/components/inbox/use-conversation-cache-effect.ts
#   Expected: 2 hits (cache-hit gate + post-sync re-read gate).

# Confirm selectedConversation.messages is no longer the input to buildMessageRenderModel:
grep -n "selectedConversation.messages" apps/app/components/inbox-workspace.tsx
#   Expected: ZERO (or only in code far from the BORD-780 region, like batch summary metadata).
```

### 5.4 Vercel preview validation matrix

(Same as previous handoff — kept verbatim because still applies.)

On the new PR's preview deploy:

1. **Set the env var** on `switchbord-app` Vercel project, **Preview** env only: `NEXT_PUBLIC_INBOX_LIVE_QUERY=true`. Trigger a redeploy of the preview branch.
2. **Smoke test:** open the inbox, select a conversation with 50+ messages. Confirm messages render. **NEW with virtualization:** the thread pane should render via `<Virtuoso>` — verify nothing breaks at the virtualization seam when liveQuery emits.
3. **AC #5/#6 — React Profiler scoping check.** Switch to thread A, then send a message in another tab to thread A. Confirm the React Profiler flame chart shows ONLY the thread pane's render — sidebar should not re-render. Then send to thread B (not selected). Confirm NEITHER pane re-renders.
4. **AC #4 — heap snapshot.** Chrome DevTools → Memory. Open a workspace with 100+ threads. Baseline heap snapshot with `liveQuery=false`. Reload with `liveQuery=true`, take a second snapshot. Compare retained size of `InboxWorkspace` subtree. Target: ≥ 40 MB drop. Document numbers in the PR.
5. **AC #7 — synthetic Dexie write.** Open two workspace tabs. POST a message into a conversation from a third (API) tab. Confirm the first tab's thread pane updates within ~50ms.
6. **R2 — scroll-restore matrix:**
   - Open a 200-msg thread → measure first-render time (target < 200ms via DevTools Performance tab).
   - Send a message at bottom → confirm scroll stays at bottom.
   - Scroll to top, receive an inbound → confirm scroll DOES NOT jump.
   - Scroll to bottom, receive an inbound → confirm scroll follows.
   - Scroll to mid-thread, receive a new message → confirm scroll DOES NOT jump.
   - **NEW with #1373 virtualization:** Virtuoso's `followOutput="smooth"` may interact with liveQuery emits differently than the legacy ScrollArea. Pay extra attention.
7. **R1 — send latency.** Send 5 messages in rapid succession. Should appear instantly. >50ms perceived delay → investigate Effect 8's flag-gated suppression.
8. **Cross-tab signout.** Sign out in one tab. Other tab's thread pane should clear within ~2s.
9. **Workspace switch.** Switch workspaces. Confirm thread pane clears AND reloads.

**Capture screenshots of (3), (4), and (6)** for the PR description.

### 5.5 Regression triage table

| Symptom | Likely cause | Quick fix |
|---|---|---|
| Empty thread on flag-on | `selectedMessageRenderModel` memo dep didn't include `threadMessages` | Re-check §4 resolution; fix dep array |
| Scroll jumps on incoming message (R2) | Virtuoso's `followOutput="smooth"` + liveQuery emit race | Profile to confirm; may need Virtuoso-specific debounce — file as P2-A-followup, not blocking |
| Virtualization gap (rows render then disappear) | Virtuoso's `itemContent` callback receiving a stale `renderItems` reference from a closure | Verify the memo's deps include the right inputs |
| Send latency regresses | Effect 8's cache-hit gate over-firing | Roll back cache-hit gate, keep only post-sync gate |
| Heap drop < 40 MB | `setLocalConversations` send-path mutations still populate `messages` | Phase 2 territory; document the number; consider holding if < 20 MB |
| liveQuery emits don't reach the thread pane | Dexie observability not firing, OR rAF coalesce dropping | Check console for Dexie errors; toggle `coalesce: "sync"` for a quick smoke test |
| Sentry capture in worker fires from BORD-780 | #1375 added worker Sentry hooks (unrelated) | Compare against `ce60beb4` main behavior with flag OFF |

**Rollback path:** flip `NEXT_PUBLIC_INBOX_LIVE_QUERY=false` in Vercel UI. No redeploy needed.

### 5.6 Merge

When validation passes:
```bash
cd /root/sb2-bord-780-v2
date -Is > /tmp/hermes-switchbord-commit-gate-ok
gh pr merge <new-pr-number> --squash --delete-branch=false
```

Then:
- **Move BORD-780 → Done** with a comment listing merge SHA + Vercel env var status.
- **Flip the flag on in Production** when ready (separate Vercel UI change — no code deploy).
- **File Phase 2 follow-up ticket** under BORD-775. Scope: migrate the ~30 `setLocalConversations` send-path mutations to write Dexie directly, drop `applyOptimisticMessages` entirely, drop `Conversation.messages` from `@repo/domain`. Acceptance criterion: full ~75 MB heap reduction (delta from Phase 1's 40 MB target).

---

## 6. Critical context (must survive compaction)

### Architectural state
- **Phase 1 (this PR):** new hook + flag-gated thread-pane subscription. Send path still uses `setLocalConversations`.
- **Phase 2 (separate ticket, NOT in scope here):** migrate send-path mutations, drop `applyOptimisticMessages`, drop `Conversation.messages` from domain type.
- **No DB / no worker changes** anywhere in BORD-780. All work in `apps/app/`.
- **Dexie schema unchanged.** The liveQuery reuses the existing `[cacheOwnerId+workspaceId+conversationId+createdAt+id]` compound index that landed in P0.

### Repository conventions
- **Force-push is policy-blocked.** Any rebase has to land on a `-v2` branch with a new PR.
- **Vercel deploys are automatic** on push. Do NOT run `vercel deploy`.
- **Git identity:** `Max Lenarciak <max@lenarciak.net>`.
- **Squash merge** PRs with `--delete-branch=false`.
- **`date -Is > /tmp/hermes-switchbord-commit-gate-ok`** is required before any commit (project-specific commit gate).

### Known footguns
- **fake-indexeddb's lossy liveQuery observability** — the integration test (`use-live-conversation-messages.integration.test.ts`) is skipped with a documented reason. AC #7 verification only happens in Vercel preview, not CI.
- **The `selectedMessageRenderModel` useMemo dep array must include `threadMessages`** (not `selectedConversation?.messages`) for the liveQuery path to work. Forget this and the thread pane shows initial cached messages but stops reacting to emits. **The test suite cannot catch this** — only React Profiler in dogfood can.
- **`flags.liveQuery` is undefined when test fixtures forget to add it to the mock** — the adversarial review caught one such case; ALL test fixtures in `use-conversation-cache-effect.test.ts` now include it. If new tests are added post-rebase, verify the flag shape.
- **Effect 8's flag-gated skips** (lines 290 and 327 of pre-rebase `use-conversation-cache-effect.ts`) are positionally fragile. The auto-merge may have shifted them — verify with `grep "!flags.liveQuery"` post-rebase.

### What worked / didn't worked in execution
- **The plan in PR #1352 is the source of truth** for design decisions. If something in the implementation seems weird, read it before changing.
- **The adversarial pre-PR review** caught 2 real issues (BLOCKER lint, HIGH missing test) and 8 other documented findings. Don't re-do its work — it's already folded into the second commit on the branch.
- **The kill-switch default-OFF posture means Phase 1 is safe to merge before dogfood signs off.** Flag-on rollout is the real risk gate. This is the operational pattern to preserve.

### Worktree state on disk
- `/root/sb2-bord-780/` — original Phase 1 worktree, branch `feat/inbox-cache-bord-780-livequery` at `7023508a`. Pre-rebase code, useful for grep / inspection.
- `/root/sb2-bord-780-handoff/` — this doc's worktree, branch `docs/bord-780-handoff` at `5637ae5f`. The previous handoff is at `docs/plans/2026-05-27-bord-780-handoff.md`; THIS doc supersedes it.
- Other worktrees (`/root/sb-bord758-*`, etc.) are unrelated.

### Linear state
- **BORD-780** in Backlog. Two comments: plan filing (2026-05-24) and Phase 1 PR open (2026-05-24). No updates since.
- **BORD-775** epic remains the parent. 7 of 10 children Done.
- **API key** is in `LINEAR_API_KEY` env var (per agent memory). Curl-based GraphQL works.

### Vercel state
- Three projects: `switchbord-web`, `switchbord-api`, `switchbord-app`. BORD-780 only affects `switchbord-app`.
- **Env var to set on resumption:** `NEXT_PUBLIC_INBOX_LIVE_QUERY=true` on the Preview env of `switchbord-app`.
- **Production** should stay OFF until dogfood signs off.

---

## 7. Quick-resume checklist (post-compaction)

In order:

- [ ] Read this file end-to-end. Don't skip §4 or §6.
- [ ] `cd /root/switchbord && git fetch origin && git log --oneline origin/main -5` to see what's changed since 2026-05-30 (the date this doc was written).
- [ ] If main has moved more, re-test the rebase to see if the conflict shape changed AGAIN. Update §4 of this doc if so.
- [ ] `curl -s -X POST https://api.linear.app/graphql -H "Authorization: $LINEAR_API_KEY" -H "Content-Type: application/json" -d '{"query":"{ issue(id: \"BORD-780\") { state { name } } }"}'` to check Linear state.
- [ ] `gh pr view 1353 --json state,mergeable_state` (if PAT permits) or curl `/repos/Switchbord/switchbord/pulls/1353` to confirm PR is still open.
- [ ] Decide: rebase per §5.2 or skip to fresh execution from scratch on a new worktree.
- [ ] Execute conflict resolution per §4.
- [ ] Run gates per §5.2.
- [ ] Push to `-v2` branch, open new PR with body from #1353 + rebase notes.
- [ ] Close #1353 with pointer comment.
- [ ] Validate in Vercel preview per §5.4 (this is the wall-clock blocker — needs a real browser session with 100+ threads).
- [ ] Merge, move ticket to Done, file Phase 2 follow-up.

If the Vercel preview validation reveals a hard regression (scroll-restore broken, > 50ms send latency, < 20 MB heap reduction, virtualization gap), DO NOT merge. Either fix in-PR or defer Phase 1 and reassess scope.

---

## 8. Out-of-scope items / open questions tracker

- **Phase 2 ticket not yet filed.** Should be done after Phase 1 merges. Scope per §6.
- **Shadow-mode retirement deferred** — currently in-tree with a code comment noting it loses meaning post-Phase-2. Retire as part of Phase 2 cleanup.
- **`subscribeToConversationMessages` is optional on the interface.** Document this clearly in any future code that consumes it. Consider making it required + having `MemoryInboxCacheStore` always implement it (it does today, but the optional marker is for legacy/partial mock stores).
- **`evicted_owner_count` telemetry** — Phase 1 emits a `foreign_owner_residue` clear event but doesn't include per-evicted-owner cardinality. Add in Phase 2 if shared-device detection is needed.
- **`inbox_cache_divergence` PostHog event** — still emitted by the shadow-mode harness in `runShadowMode`. Becomes trivially true post-Phase-2 (cache vs React state are the same store). Retire then.
- **#1372 instrumentation event names** — `inbox_render_model`, `inbox_thread_messages_fetch` — these are new on main. Verify they don't collide with BORD-780's events (`inbox_cache_hit`, `inbox_cache_miss`, etc.). At a glance they don't.

---

## 9. Files reference

### On the open branch (`feat/inbox-cache-bord-780-livequery`)

Created:
- `apps/app/lib/inbox-cache/use-live-conversation-messages.ts` (5,741 bytes)
- `apps/app/lib/inbox-cache/use-live-conversation-messages.test.ts` (11 tests)
- `apps/app/lib/inbox-cache/use-live-conversation-messages.integration.test.ts` (1 SKIPPED test)
- `apps/app/lib/inbox-cache/memory-store-subscriptions.test.ts` (15 tests)

Modified:
- `apps/app/lib/inbox-cache/types.ts` — interface additions
- `apps/app/lib/inbox-cache/memory-store.ts` — observer impl + notify hooks
- `apps/app/lib/inbox-cache/dexie-store.ts` — liveQuery impl
- `apps/app/lib/inbox-cache/dexie-store.test.ts` — +5 tests
- `apps/app/lib/inbox-cache/flags.ts` — liveQuery flag (default OFF)
- `apps/app/lib/inbox-cache/flags.test.ts` — +3 tests
- `apps/app/lib/inbox-cache/index.ts` — barrel re-exports
- `apps/app/components/inbox-workspace.tsx` — **MAJOR CONFLICT, see §4**
- `apps/app/components/inbox/use-conversation-cache-effect.ts` — **AUTO-MERGED, REVIEW per §4 Zone 2**
- `apps/app/components/inbox/use-conversation-cache-effect.test.ts` — +2 liveQuery=on tests + flag-shape fix

### On main since fork-point that affect BORD-780

- `apps/app/components/inbox-workspace.tsx` — #1360 + #1371 + #1372 + #1373 all modified this file
- `apps/app/components/inbox/media-grouping.ts` — #1360 added `buildMessageRenderModel`
- `apps/app/components/inbox/use-conversation-cache-effect.ts` — #1372 added perf instrumentation
- `apps/app/lib/inbox-performance.ts` — NEW file from #1372 with `getInboxPerformanceNow`, `bucketInboxPerformanceCount`, `captureInboxPerformance`

### Other relevant files (unchanged, for reference)
- `docs/plans/2026-05-24-bord-780-dexie-livequery.md` — original implementation plan (PR #1352)
- `docs/plans/2026-05-27-bord-780-handoff.md` — first handoff (PR #1369, now SUPERSEDED by this doc)

---

## 10. Outcomes to verify before declaring "done"

- [ ] Phase 1 merged into main on a `-v2` branch.
- [ ] Vercel Preview env has `NEXT_PUBLIC_INBOX_LIVE_QUERY=true` AND the AC validation matrix passed.
- [ ] PR description includes heap before/after numbers (target ≥ 40 MB).
- [ ] React Profiler screenshots in PR description show scope-isolated re-renders.
- [ ] Vercel Production env still has flag OFF (rollout to prod is a separate decision).
- [ ] BORD-780 moved to Done with a comment recording merge SHA + Vercel env state.
- [ ] Phase 2 follow-up ticket filed under BORD-775.
- [ ] PR #1369 closed (the 2026-05-27 handoff PR — superseded by THIS doc).
- [ ] PR #1352 either merged or closed with rationale (the planning PR — still open as of writing).

If anything in this list is unchecked at the end of the next session, this handoff hasn't been fully consumed.
