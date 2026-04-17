# Switchbord UI/UX Design Brief — 2026-04-17

## Role and intent

Switchbord is a WhatsApp operations platform for revenue, support, and ops teams.
Archetype references (in priority order):

1. **Linear** — operator-tool gravity, dark-first, density, keyboard-first, precision
2. **Plain** — inbox clarity, thread-first, quiet chrome, restrained brand color
3. **Intercom** — conversation affordances, quick actions, sidebar modality
4. **Stripe** — landing gravitas and brand mark system
5. **Vercel** — serverless-to-product polish, crisp chrome, kbd hints

Not references: Slack, Salesforce Service Cloud, Zendesk (too heavy / busy / legacy).

## Brand personality

- Quiet confidence — not loud, never playful. WhatsApp green is a color we live *next* to, not a color we wear.
- Operator-grade — dense where density serves, roomy where focus serves.
- Trust-forward — we handle sensitive customer conversations. Every pixel has to read "serious".

## Design tokens — current vs target

| Token | Current | Target |
|---|---|---|
| Radius | 0.3rem (very small) | 0.5rem (shadcn default — softer but crisp) |
| Primary | emerald-600 | emerald-600 for accents only, near-black for primary CTAs on light mode |
| Font | Inter (default shadcn) | Inter Variable with `cv01, ss03` opentype features |
| Font weight scale | 400 / 500 / 700 | 400 / 510 / 590 (Linear signature) |
| Sidebar bg (light) | oklch(0.985 0 0) near-white | unchanged |
| Border color | oklch(0.922 0 0) | unchanged; add `rgba(0,0,0,0.04)` hairline variant |
| Shadow scale | shadcn default | Add Linear-style luminance-step surfaces: `bg-card` (elevated), `bg-muted` (recessed) |
| Motion | none | `--motion-duration-fast: 120ms`, `--motion-easing-standard: cubic-bezier(0.2, 0, 0.38, 0.9)` |

Keep light mode default (alpha is B2B SaaS; operators want brightness). Dark mode
parity is a post-alpha polish — we do not ship a toggle until dark parity is
graded full.

## Typography

Ship these utility classes in `globals.css`:

```css
.font-display {
  font-family: 'Inter Variable', Inter, system-ui, sans-serif;
  font-feature-settings: 'cv01', 'ss03';
  font-weight: 510;
  letter-spacing: -0.032em;
}
.font-ui {
  font-family: 'Inter Variable', Inter, system-ui, sans-serif;
  font-feature-settings: 'cv01', 'ss03';
  font-weight: 400;
}
.font-mono-ui {
  font-family: 'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, monospace;
  font-feature-settings: 'ss01', 'cv03';
  font-size: 0.8125rem;
  letter-spacing: -0.01em;
}
```

Apply `font-display` to every heading in the shell (sidebar, page titles,
section titles). Apply `font-mono-ui` to: API keys, IDs, phone numbers, webhook
URLs, verification tokens, message-provider IDs, and timestamps in operator
views.

Heading scale (new):

- h1 display: `text-3xl font-display tracking-tight` (30px / 510 / -0.032em)
- h2 page title: `text-2xl font-display tracking-tight` (24px / 510)
- h3 section: `text-lg font-display` (18px / 510)
- label: `text-xs uppercase tracking-wider text-muted-foreground font-medium`

## Surface system (light mode)

Introduce a three-step elevation convention:

1. `bg-background` — page canvas (near-white)
2. `bg-card` — elevated panels, cards, rows on hover, drawers
3. `bg-muted` — recessed wells: composer input, code blocks, readonly pill groups

Every elevated surface uses a **1px hairline border** (`border-border/60`) —
never a drop shadow. Drop shadows only on floating elements (DropdownMenu,
Popover, HoverCard, CommandDialog) using shadcn defaults.

## Motion convention

- 120ms for micro: hover, pressed, focus ring appearance
- 180ms for small: collapsible expand/collapse, sheet slide, drawer slide
- 240ms for modal/dialog enter/exit — use shadcn default

Never animate layout-shifting properties (width, height) without a
`content-visibility` or `will-change` escape hatch. Prefer `transform` and
`opacity` for any motion over 80ms.

## Component-level rules

### Buttons

- Primary: emerald-600 bg, weight 510, radius 0.5rem, `h-9` default.
  Only used for the single most important action per screen.
- Secondary: `bg-background border border-border hover:bg-muted` — most actions.
- Ghost: no border, hover `bg-muted` — toolbar actions, icon buttons.
- Destructive: destructive bg on hover only; rests as ghost red text.
- Any button that mutates must show a spinner inline, never replace the label.

### Forms

- Every `<Input>` gets `h-9` (not default `h-10`) to match button height.
- Group related fields into `<Card>` with `text-sm font-medium` label at top
  and a muted `text-xs` description below.
- Use shadcn `Field` primitive where available (BORD shipped `field.tsx`).
- **All form errors inline below the input** — never a toast for field-level errors.
- Success toasts are short (3s), action verbs: "Saved", "Sent", "Updated".

### Empty states — convention

Every list/empty-view must render:

1. An emerald-tinted icon in a rounded square (40×40 `rounded-lg bg-emerald-50 text-emerald-700`)
2. `h3` title — 6 words max — states what *would* be here
3. `p` one-liner — 12 words max — explains what to do
4. Primary CTA button to the next step
5. Secondary "Learn more" link to docs — optional

No filter chips or search bars render in empty state. No skeleton spinner.

### Skeleton loader — convention

- Use `Skeleton` from shadcn with `animate-pulse` (shadcn default).
- For list rows: render the exact row skeleton shape, never a generic line.
- For a single panel: 3 stacked `Skeleton` blocks representing title, body, footer.
- Always match final-content dimensions to prevent layout shift.

### Inbox row density

Current: comfortable-3-line, sometimes overflowing. Target: Linear/Plain-grade
compact row.

- Row height: 64px exactly, `px-3 py-2`
- Grid: avatar 32px · name + preview column (flex-1) · timestamp + unread dot
- Name: `text-sm font-medium` (510) when unread; `text-sm text-muted-foreground` when read
- Preview: `text-xs text-muted-foreground line-clamp-1`
- Channel badge: only render on hover for density
- Unread dot: `size-1.5 bg-emerald-500 rounded-full`
- Selected row: `bg-muted` — no border color change, no shadow
- Hover: `bg-muted/50`

### Command palette

Already shipping (BORD-204). Groups to finalize: Navigation / Actions / Recent
/ Docs. Add `?` shortcut help inside the palette (press `?` to toggle shortcut
list in the same dialog) rather than a separate dialog.

### Microcopy checklist (to fix across the shell)

- "Operator account provisioned in Supabase Auth" → "Sign in with your team email"
- "Use the workspace credentials provisioned in Supabase Auth" → (remove, redundant)
- "Durable runtime" → (remove — the landing doesn't say this)
- "GB WhatsApp Ops" → "Switchbord" (legacy name in `<title>`)
- "Build abc1234" → keep, but gate behind `?` help overlay (hide from chrome)
- Every "workspace_secret_bindings" in UI → "provider credentials"
- Every "phone_number_id" in UI → "WhatsApp phone ID" + tooltip with Meta docs link
- Every TODO/FIXME visible to operators → remove entirely

### Sidebar polish

- Logo area: wordmark expanded, icon-only collapsed (already correct)
- Nav item: `h-9 px-3` with `text-sm`
- Hover: `bg-muted` — no icon color shift
- Active: `bg-muted font-medium` + left 2px emerald rail via `::before`
- Collapse: Settings group into a single `Settings` entry with sub-nav revealed in a drawer on click
- Pin "Getting started" nav item when onboarding not complete (link to /welcome)

### Toast/notification

- Top-right on desktop, top-center on mobile
- `bg-card border border-border shadow-md` — no colored borders for info
- Only destructive uses `border-destructive/50 text-destructive`
- Action buttons: `text-emerald-700 font-medium` with no background

## Landing page polish (apps/web)

Discovered problems (from vision review scoring 3/10 vs Linear):

1. No product hero visual — just text and CTAs
2. Broken GitHub star badge
3. Flat feature grid with no depth
4. No brand color accents beyond CTA
5. Static hover states

Ship in this order:

1. Replace hero with: text stack on left, rendered product screenshot on right
   (inbox + conversation panel, 16:10 aspect, clipped with 1px border + xl radius)
2. Fix/remove broken GitHub star badge
3. Add soft emerald-tinted mesh gradient behind hero + below "Transparent by default"
4. Upgrade feature grid: card hover lifts 2px, border shifts to `border-emerald-500/40`
5. Add logo cloud strip ("Trusted by") — even if starter customers only
6. New section: "See it in action" with a 3-frame visual of inbox → broadcast → settings
7. Add a sticky "Get started" CTA in the footer that pins above the viewport bottom on scroll past hero

Stay light mode on the landing for alpha; defer the Linear-style dark canvas
to a future brand refresh once alpha ships.

## What NOT to change (explicit)

- No new design system library — we use shadcn/ui v4 with CSS-first config. Period.
- No new color for "warning" beyond amber-500 already in use.
- Do not introduce custom icons — lucide-react only.
- Do not break the existing `SettingsOverviewProvider` context contract.
- Do not change routes (BORD-188 route-based settings stays).

## Verification checklist

After each change:

- [ ] Visual: browser_vision against the changed page + compare to Linear/Plain reference
- [ ] A11y: every interactive element keyboard-reachable, focus ring visible
- [ ] Dense: max 80 characters per line in any prose block
- [ ] Motion: no `transition: all` anywhere; only named properties
- [ ] Microcopy: zero engineer-jargon visible to operators

## Deliverables (this sprint)

1. Design tokens + motion + font-display utility in globals.css (worktree A)
2. Empty-state component library at `packages/design-system/components/empty-state.tsx` (worktree A)
3. Skeleton row primitives for inbox/conversations/campaigns (worktree A)
4. Inbox row density pass (worktree B)
5. Sidebar left-rail active state, Settings collapse (worktree B)
6. Microcopy sweep across shell + legacy name fix (worktree C)
7. Landing polish: hero visual placeholder + feature card depth + mesh gradient (worktree D)
