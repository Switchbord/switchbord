---
name: gb-linear-execution
description: Use when working in gb-fu-charles on roadmap organization, issue slicing, milestones, or Linear sync. Keeps planning work anchored to planning/linear and the current GB team in Linear instead of creating parallel planning docs.
---

# GB Linear Execution

Use this skill when a task touches:

- roadmap or backlog organization
- project and milestone structure
- issue creation or refinement
- planning doc consolidation
- Linear import or sync behavior

## First reads

- `planning/linear/README.md`
- `planning/linear/OPERATING_MODEL.md`
- `planning/linear/PROJECT_BRIEF.md`
- `planning/linear/BACKLOG.yaml`
- `planning/linear/ISSUE_TEMPLATES.md`
- `apps/docs/operations/linear-planning.mdx`

## Core rules

- treat `planning/linear/*` as the canonical planning pack
- treat long-form docs in `docs/` as source material, not the day-to-day execution surface
- do not create new roadmap docs if the change belongs in an initiative, project, milestone, issue, or project document
- prefer outcome-based projects and PR-sized issues
- keep planning changes syncable through `pnpm linear:sync`
- treat project `Overview` documents as the default Linear doc surface; do not spray placeholder updates into every project
- before starting a substantial coding slice, identify the active Linear issue and move it to `In Progress` if it is the current execution focus
- after landing code, mark clearly completed issues `Done`, move partial follow-ons to `In Progress` or `Backlog`, and collapse obvious duplicates instead of leaving stale parallel issues
- if a hardening slice lands only part of a broader auth, tenancy, onboarding, or permissions track, close the delivered issue for the shipped sub-slice and immediately move the residual follow-up issue to `In Progress` or `Backlog`
- set priorities explicitly for active blockers and near-term runtime work; do not leave everything at priority `0`
- treat project progress as issue-derived signal; do not rely on project `backlog` state alone to understand current execution
- if coding reveals a substantial blocker, missing feature-parity requirement, or architectural gap that is not already clearly tracked, create or update a Linear issue before ending the session
- if a slice changes auth, tenancy, onboarding, invites, or role permissions, update or create the corresponding Linear issue before ending the session
- privilege-boundary changes should be reflected explicitly in issue scope or notes so the board says who can do what now versus before
- migration or RPC-backed auth/invite work is not complete until the migration exists in-repo and the relevant issue reflects that fact
- do not leave substantial discoveries only in chat, scratch notes, or PR prose

## Current Linear fit

- current workspace organization: `gb-wap`
- current execution team: `GB`
- initiatives, projects, milestones, project `Overview` documents, labels, and seed issues are imported from `planning/linear/BACKLOG.yaml`

## Commands

Preview the next sync:

```bash
pnpm linear:sync
```

Apply the sync:

```bash
pnpm linear:sync:apply
```

Apply the sync and seed one initial project update when a project has none:

```bash
pnpm linear:sync:apply:with-updates
```

## Practical guidance

- update `BACKLOG.yaml` before changing Linear structure manually
- use `PROJECT_BRIEF.md` for the concise product narrative
- keep issue descriptions aligned with `ISSUE_TEMPLATES.md`
- only tighten skill enforcement after the planning pack reflects the real workspace shape
- treat a discovery as substantial when it blocks the current slice, forces cross-surface follow-up, reveals parity drift, or requires an architectural decision outside the current PR
- prefer updating an existing Linear issue when the discovery is already in scope; otherwise create a new issue in the relevant project or triage lane
- when reviewing Linear health, compare live issue and project state against the implemented repo state, not just `planning/linear/BACKLOG.yaml`
- when auth or access-control work lands, prefer one closed issue for the shipped behavior plus one clearly-scoped follow-up issue over leaving a broad access item half-open
