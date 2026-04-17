# Implementation Phase Handoff — 2026-04-17

Context-compression checkpoint before transitioning from **planning + design** (this session) to **implementation**.

## Session output snapshot

### Skills created / patched
- NEW `switchbord-design-system` (category: ui) — mandatory for every UI-touching subagent from here on. Emerald/green-border as scarce accent, canonical Card shape (`border-border/70`), 13-item anti-AI-slop checklist, PR reviewer criteria.
- PATCHED `switchbord-security-precommit` — added parallel-subagent worktree-isolation guidance (two cross-contamination incidents this session proved the need).
- PATCHED `multi-tenant-workspace-scoping` — added AI-tool factory pattern (`buildAssistantTools(workspaceId)`) + template for new server pages/routes/tools.

### Config
- `~/.hermes/profiles/switchbord/config.yaml` → `delegation.max_iterations: 150` (was 50).

### PRs opened (7 MERGEABLE, awaiting review/merge)
| PR | Branch | Nature |
|---|---|---|
| #318 | security/setup-workspace-scoping | BORD-152 core hardening (getSettingsOverview required workspaceId + 6 callers + /setup wizard back-nav) |
| #319 | chore/ui-and-settings-cleanup | docs favicon sync + env-var fallback gated to NODE_ENV≠production |
| #338 | fix/ai-provider-save-v2 | persist AI provider keys via workspace vault |
| #339 | chore/ci-cleanup | fix chronic CI noise (secret-scan, docs-sync, biome format) |
| #349 | design/aesthetic-uniformity-exemplar | Design doc + /settings/general exemplar migration |
| #371 | design/settings-architecture | IA refactor design doc (no code) |
| #393 | design/papermark-comparison | Marketing surface comparison design doc |

### Linear issues created (78 total)

Grouped by roadmap parent:

- **Quick fixes + requests (BORD-211→214, 273→277):** support function, community hub, i18n app, i18n docs, logo-upload bug, webhook copy button, workspace user mgmt + roles, workspace switcher, changelog system
- **Observability roadmap (BORD-215 parent → 216-228):** token spend (Margaret vs customer segmented), messaging metrics, /insights UI, PostHog/Sentry/Better Stack, Phase 1-3 phasing
- **Margaret implementer roadmap (BORD-229 parent → 230-237):** createTemplate, createCampaign, createJourney, sendMessage, updateContact/tagContacts, approval gates, tool RBAC, implementer prompt
- **Aesthetic uniformity roadmap (BORD-238 parent → 239-257):** per-settings-page migrations + operator sidebar + inbox + templates + campaigns + journeys + welcome/setup + empty states + skeletons + dark mode
- **Settings IA refactor (BORD-258 parent → 259-272):** delete duplicate /providers, consolidate credential flows, new IA (Workspace/Integrations/Operations), multi-channel list prep, tooltips, sample-onboarding actions
- **Marketing surface (BORD-278 parent → 279-288):** trust logos, GitHub stars widget, /pricing page, /security landing page, changelog MDX+RSS, footer expansion, docs entry strip, /customers, /compare, /solutions per-use-case

### Branch state after session
- 11 local branches (down from ~30 at session start)
- 1 worktree (/root/switchbord only — all `/root/sb-*` and `/root/switchbord-*` worktrees removed)
- Orphans deleted: `feat/ai-assistant-sidebar`, `feat/bord-172-173-176-llm-privacy`, `ci/docs-openapi-sync`, `feat/alpha-observability`, `chore/branding-wordmark-favicon`, `integrate/housekeeping` (PR #283 closed), `fix/ai-provider-save` (replaced by v2)

## Implementation-phase priorities (recommended)

Phase ordering rationale:
1. Merge the safe low-risk PRs first to get main healthy
2. Fix CI so every subsequent PR shows a meaningful green
3. Tackle the highest-impact UX bugs
4. Then feature roadmap

### Phase 1 — Main hygiene (merge + verify, 1-2 hrs)
- Merge PR #339 (CI cleanup) — this unblocks green verify on all other PRs
- Merge PR #319 (docs favicon + env-gate security)
- Merge PR #318 (BORD-152 security hardening)
- Merge PR #338 (AI provider save)
- Re-verify all others rebase cleanly; merge #349, #371, #393 design docs

### Phase 2 — Quick UX fixes (next sprint)
- BORD-273 logo preview bug (P2, small)
- BORD-274 webhook copy button (P3, tiny — likely 30 min)
- BORD-259 delete /settings/providers duplicate (P2, small)
- BORD-260 consolidate Meta credential entry (P2, medium)
- BORD-270 noise removal pass (P3, medium)

### Phase 3 — Design system migration (parallelizable)
- Use worktree isolation per the updated security-precommit skill
- Load `switchbord-design-system` skill in every subagent
- Batch BORD-239–257 3 at a time (one per worktree)
- PR #349 is the exemplar — each subsequent migration follows that pattern

### Phase 4 — Major features (sequential dependencies)
- BORD-235 approval-gated tool pattern (foundation for Margaret implementer work)
- BORD-236 tool RBAC + workspace scoping (security precondition)
- THEN BORD-230/231/233 (createTemplate, createCampaign, sendMessage)
- Workspace switcher (BORD-276) depends on multi-tenant safety updates to resolver — work with BORD-152 still-open list*/getWorkspaceContext hardening
- Observability (BORD-216→224) parallel-safe once schema lands

### Phase 5 — Marketing + community (longer horizon)
- BORD-283 changelog MVP
- BORD-281 /pricing page
- BORD-282 /security landing
- BORD-211 support button + Linear ticketing
- BORD-212 community hub (Canny/Linear/Discord)
- BORD-213 i18n app + BORD-214 i18n docs (Italian first)

## Known issues / gotchas

- **CI verify** fails on every PR until #339 merges (2 `(admin as any)` lint errors in supabase-adapter.ts at lines 4912 + 5165)
- **Cross-contamination risk**: parallel subagents on shared working tree created bad commits twice. Use `git worktree add` pattern from the patched security skill.
- **BORD-152 still-open**: `listContacts/listConversations/listTemplates/listCampaigns/getUsageStats/getWorkspaceContext/getWorkspaceAccessSettings` still have optional `workspaceId?:string` with `readSingleWorkspace` fallback. Addressed on `security/ai-tool-workspace-scoping` branch — needs completion (was 60% done when iteration budget exhausted in Wave 1). Stash: `subagent-partial-ai-tool-scoping-NEEDS-REBASE` on that branch.
- **Next-forge blog**: BORD-277 + BORD-283 — whether next-forge has a blog module is unconfirmed. First implementation step is investigate before committing to an approach.

## Key external credentials
- `LINEAR_API_KEY` in env (GraphQL to api.linear.app — worked cleanly this session despite skill-note warning)
- `CANNY_SECRET_KEY` in .env.local (unused so far, relevant to BORD-212 + BORD-277)
- `MINTLIFY_API_KEY` in .env.local
- Supabase project ref: `jazlpcbhkjtsbxeevesq`
- BORD team ID: `dcf7ec57-f57f-474b-92bf-b583e9705ada`

## Sub-agent invocation template (post-bump)

```
delegate_task:
  goal: "<clear, bounded>"
  context: "<skills to load, paths, prior PRs, worktree path if isolated>"
  toolsets: ["terminal", "file", "skills", "web", ...]
  # max_iterations now defaults to 150 via config
```

For parallel workstreams, create isolated worktrees first:
```
cd /root/switchbord
git worktree add /root/sb-agent-<slug> -b <branch> origin/main
# Then in the subagent context: "Work in /root/sb-agent-<slug>"
```

## What NOT to do in implementation phase

- Don't land a UI change without loading `switchbord-design-system` skill
- Don't add a new `workspaceId?: string` adapter signature with `readSingleWorkspace` fallback
- Don't accept `workspaceId` as a tool inputSchema field for Margaret tools (LLM controls it)
- Don't run parallel subagents on the shared `/root/switchbord` working tree — use worktrees
- Don't merge PRs that introduce new biome errors (warnings OK if pre-existing)
