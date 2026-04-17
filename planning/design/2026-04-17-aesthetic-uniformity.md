# Aesthetic Uniformity — 2026-04-17

Status: design foundation + first exemplar (this PR). Full migration tracked in
Linear as `Design system uniformity — green-border aesthetic across app`.

Scope: establish a single visual language (the "green-border aesthetic" from the
landing page) across the Switchbord operator app; codify it as
`skills/ui/switchbord-design-system`; migrate `/settings/general` as the
reference implementation. Do NOT rewrite all pages in this PR.

---

## 1. Current state — landing vs app

### Landing (`apps/web/app/page.tsx`) — the reference
What works:

- Restrained palette — zinc neutrals + emerald accent only
- Hairline borders (`border-border`, `border-emerald-500/20`) — no heavy drop shadows
- Scarcity-driven emerald usage: one solid emerald CTA, one soft emerald badge,
  small emerald dots for live/complete states
- Consistent `max-w-6xl` container, `px-6` padding, `py-20`–`py-24` section spacing
- Feature cards lift on hover (`hover:-translate-y-0.5 hover:border-emerald-500/40`)
- Preview "mockups" that look like real app surfaces (not ornamental illustrations)
- Zero gradients, zero emoji, zero ornamental separators

Signature classes (file:line):
- `apps/web/app/page.tsx:81` — hero mockup frame `border-emerald-500/20` + glow
- `apps/web/app/page.tsx:191` — soft emerald badge
- `apps/web/app/page.tsx:276` — lift-on-hover feature card
- `apps/web/app/page.tsx:342` — "Sent" pill
- `apps/web/components/landing-nav.tsx:421` — solid emerald CTA

### App (`apps/app`) — the inconsistency

The app has the same design tokens but applies them inconsistently. Below are 8
concrete examples where the same conceptual unit is rendered differently.

| # | Concept          | File:line                                                   | Class used                                                                 |
|---|------------------|-------------------------------------------------------------|----------------------------------------------------------------------------|
| 1 | Settings section | `apps/app/components/settings-general.tsx:109`              | `flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6` |
| 2 | Settings section | `apps/app/components/settings-customer-data.tsx:122`        | same as (1) — good                                                         |
| 3 | Settings section | `apps/app/components/settings-billing.tsx:82`               | same as (1) — good                                                         |
| 4 | Inner info panel | `apps/app/components/settings-developers.tsx:130`           | `rounded-xl border border-border/70 p-4`                                   |
| 5 | Inner info panel | `apps/app/components/settings-channel.tsx:779`              | `rounded-xl border border-border/70 p-4` — good                            |
| 6 | Top-level panel  | `apps/app/components/settings-channel.tsx:474`              | `rounded-lg border p-6 space-y-8` — DIFFERENT radius + no `/70`            |
| 7 | Top-level panel  | `apps/app/components/settings-channel.tsx:542`              | `rounded-lg border p-6 space-y-6` — different spacing again                |
| 8 | Mono display     | `apps/app/components/settings-developers.tsx:155`           | `rounded-lg bg-muted/60 px-3 py-2`                                         |
| 9 | Warning box      | `apps/app/components/settings-channel.tsx:547`              | `rounded-lg border border-amber-200 bg-amber-50 p-4` (no dark-mode on 999) |
| 10| "Saved" Badge    | landing page-style                                           | `border border-emerald-500/20 bg-emerald-50 text-emerald-700` — not reused  |

Summary: 3 different card shapes (`rounded-xl` + `border-border/70`, `rounded-lg`
+ `border`, `rounded-md` + `border bg-muted/50`); a `<section>`-based settings
pattern that competes with `<Card>` elsewhere; no consistent use of the landing-page
emerald soft-badge for success states.

---

## 2. Settings pages audit (one section per page)

### `/settings/general` — `settings-general.tsx` (215 lines)
- Uses the `<section>` pattern (not `<Card>`) for the Workspace profile block
- Uses `Field`/`FieldGroup` correctly ✅
- Has a nested `div.pt-4 border-t` for "Workspace logo" — inconsistent divider
- Save button right-aligned, save status text left-aligned ✅
- No emerald accent on the save CTA (uses default Button — which IS emerald via
  primary token, but the visual effect is muted compared to the landing page)

### `/settings/channel` — `settings-channel.tsx` (1047 lines — LONG)
- Mixes `<section className="rounded-lg border p-6">` (l.474, 542, 616, 758, 908)
  with `<section className="flex flex-col py-8 border-b">`
- Multiple amber warning boxes with inconsistent dark-mode handling (l.547 has
  dark variants; l.999 does not)
- Nested `rounded-xl border border-border/70` panels inside `rounded-lg` sections
  — 2 levels of border inside 1 page
- Validation status badges on every row (noise)
- **Flag: high-effort migration, should be split into sub-sections**

### `/settings/customer-data` — `settings-customer-data.tsx` (368 lines)
- Single `<section>` with nested form ✅ consistent with general
- Uses `<Card>` inside the section in places — duplicates the visual frame

### `/settings/developers` — `settings-developers.tsx` (377 lines)
- 3 sections with the same `<section className="flex flex-col py-8 border-b">` shell ✅
- Inner panels use `rounded-xl border border-border/70` consistently ✅
- Mono code blocks: `rounded-lg bg-muted/60 px-3 py-2` ✅
- **Close to the target shape** — minor cleanup

### `/settings/providers` — `settings-providers.tsx`
- Single section wrapper; delegates to `ProviderSecretsPanel`
- **Flag: ProviderSecretsPanel has its own Card pattern** — needs to be audited
  separately (3 sub-cards, per-credential saves)

### `/settings/billing` — `settings-billing.tsx` (197 lines)
- Uses the `<section>` shell ✅
- Plan cards use a custom shape — worth pulling into a shared `PlanCard`

### `/settings/access`
- Needs audit (member + role list)

### `/settings/usage`
- Uses `<UsagePanel>` component — audit against design system

### `/settings/api-keys`
- Likely uses a table + action buttons — audit for hierarchy

### `/settings/ai-providers`
- Similar to providers page — audit `llm-providers-panel.tsx`

### Other surfaces (not in this PR scope, tracked in Linear)
- `apps/app/components/operator-sidebar.tsx` — sidebar header/footer spacing
- `apps/app/components/inbox-sidebar.tsx` + `inbox-workspace.tsx` — dual sidebar,
  emerald unread dots (already landing-aligned ✅)
- `apps/app/components/campaigns-*.tsx`, `templates-*.tsx`, `journey-editor/*` —
  audit separately
- `apps/app/components/setup-wizard.tsx` — progress bar + checklist pattern
- `apps/app/components/welcome-wizard.tsx` (if exists) — onboarding

---

## 3. Migration plan — phased

### Phase 1 (THIS PR): Foundation
- Skill `switchbord-design-system` — primitives, rules, anti-patterns
- Design doc (this file)
- Exemplar migration: `/settings/general` → canonical `<Card>` + `border-border/70`
  structure

### Phase 2: Settings surface (1–2 days per page, 7 PRs)
- `/settings/access`
- `/settings/usage`
- `/settings/developers` (close to target already — cleanup only)
- `/settings/customer-data` (close to target)
- `/settings/billing` (pull out `PlanCard` shared primitive)
- `/settings/ai-providers`
- `/settings/api-keys`

### Phase 3: Heavy surfaces (2–3 days each)
- `/settings/channel` (1047 LOC — sub-divide + unify)
- `/settings/providers` + `ProviderSecretsPanel` (per-credential card pattern)

### Phase 4: Product surfaces
- Operator sidebar (footer/user area)
- Inbox header + thread pane (already close)
- Templates studio + template builder
- Campaigns list + composer
- Journey editor canvas + inspector
- Setup wizard
- Welcome wizard / create-workspace

### Phase 5: Polish
- Empty states — standardize on the `empty.tsx` primitive with emerald accent
- Skeleton loading — ensure every async boundary uses `<Skeleton>` not spinners
- Dark-mode spot-check across all pages
- Storybook refresh

---

## 4. Before / after

### Before (current `/settings/general`)
```tsx
<div className="grid gap-4 lg:grid-cols-2">
  <section className="flex flex-col py-8 first:pt-4 border-b border-border last:border-0 w-full mb-6">
    <div className="mb-6 space-y-1">
      <h2 className="text-xl font-semibold tracking-tight">Workspace profile</h2>
      <p className="text-sm text-muted-foreground">Update the operator-facing identity for this workspace.</p>
    </div>
    <div className="space-y-6 flex flex-col">
      <form className="flex flex-col gap-5" onSubmit={handleWorkspaceSubmit}>
        <FieldGroup>…</FieldGroup>
        <div className="flex items-center justify-between gap-3">
          <SaveStatus status={saveStatus} />
          <Button type="submit">Save workspace</Button>
        </div>
      </form>
      {/* Workspace logo */}
      <div className="pt-4 border-t border-border/60">
        <div className="mb-3 space-y-1">
          <p className="text-sm font-medium">Workspace logo</p>
          <p className="text-xs text-muted-foreground">…</p>
        </div>
        <WorkspaceLogoUpload workspaceName={overview.workspace.name} size="md" />
      </div>
    </div>
  </section>
</div>
```

Problems:
- Uses `<section>` + `<h2>` + `<div.border-t>` instead of `<Card>` primitives
- Two concerns (profile form, logo upload) concatenated in one container via a
  border-top divider — feels tacked on
- `text-xl` heading competes with the AppShell page title (also `text-xl`)
- `grid lg:grid-cols-2` with only ONE child does nothing on desktop

### After (exemplar, this PR)
```tsx
<div className="mx-auto w-full max-w-4xl space-y-8">
  <Card className="border-border/70">
    <CardHeader>
      <CardTitle className="text-base font-semibold tracking-tight">
        Workspace profile
      </CardTitle>
      <CardDescription>
        Operator-facing identity for this workspace.
      </CardDescription>
    </CardHeader>
    <CardContent>
      <form className="flex flex-col gap-6" onSubmit={handleWorkspaceSubmit}>
        <FieldGroup>…</FieldGroup>
        <div className="flex items-center justify-end gap-3">
          <SaveStatus status={saveStatus} />
          <Button type="submit">Save workspace</Button>
        </div>
      </form>
    </CardContent>
  </Card>

  <Card className="border-border/70">
    <CardHeader>
      <CardTitle className="text-base font-semibold tracking-tight">
        Workspace logo
      </CardTitle>
      <CardDescription>
        Shown in the operator app and exported assets.
      </CardDescription>
    </CardHeader>
    <CardContent>
      <WorkspaceLogoUpload workspaceName={overview.workspace.name} size="md" />
    </CardContent>
  </Card>
</div>
```

Wins:
- Two distinct concerns → two distinct `<Card>`s, visually separate with `space-y-8`
- Uses shadcn `Card` primitive throughout (consistency with future pages)
- `border-border/70` matches the landing-page hairline
- `text-base font-semibold` heading — does not compete with AppShell title
- Save button retains default emerald (solid primary) — that's the one emerald
  accent per viewport
- Container width `max-w-4xl` — readable form width, consistent with settings pages

---

## 5. How we guarantee it sticks

1. **Skill**: `switchbord-design-system` is loaded by every UI-touching subagent
   (mandatory in controller instructions). It contains the anti-pattern checklist
   and the page-structure template.
2. **Reviewer checklist**: Section 16 of the skill lists pass/fail criteria for
   every UI PR.
3. **Exemplar**: `/settings/general` (this PR) is the reference. Future migrations
   copy its shape, not invent their own.
4. **Linear issues**: One sub-issue per surface, scoped 1–2 days. No surface gets
   migrated without a dedicated ticket, so drift is traceable.
5. **Storybook**: Future — add design-system story that documents the canonical
   Card shape, Button hierarchy, Badge variants side-by-side.

---

## 6. Open questions

- Do we want a separate "dense" settings variant (e.g. for channel page sub-sections)
  or force everything to the canonical `<Card>`?
- Should `<ProviderSecretsPanel>` three-card pattern become a reusable
  `<CredentialCard>` primitive in `@repo/design-system`?
- Dark-mode sweep: which pages currently break in dark? (spot-check during Phase 2)
