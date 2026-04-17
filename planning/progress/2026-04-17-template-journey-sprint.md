# Template + Flow + Journey Graph Sprint — Progress Report

Date: 2026-04-17 (late evening)
Scope: Deep-dive feature sprint on WhatsApp template authoring + graphical journey editor.

## 🎯 What was asked

User: "tackle something objectively difficult, review the docs on fb whatsapp, also have context7 mcp server — implement both a graphical template creator and renderer AND a workflow editor with graphical elements (perhaps base yourself on eleven labs agent workflows)."

## 🚢 What shipped (3 PRs, all merged)

### PR #315 — feat(templates): pixel-accurate WhatsApp template renderer
- Full phone-frame chrome (#E9EDEF canvas, WhatsApp green header, avatar, action glyphs)
- Classic WhatsApp doodle background via inline SVG data-URI
- Bubble: 280px max, 12px radius with 4px tail corner, CSS-triangle tail, exact 6/7/8/9 padding
- Markdown mini-parser at `packages/whatsapp/render.ts` — `*bold*`, `_italic_`, `~strike~`, ``` ```mono``` ```
- All 7 WhatsApp button types: QUICK_REPLY, URL, PHONE_NUMBER, COPY_CODE, OTP, FLOW, VOICE_CALL
- Correct button ordering per Meta spec: QR first (max 3 visible + "See all" overflow), CTAs after
- Typed glyph per button type (Reply / ExternalLink / Phone / Copy / Key / ArrowRight / PhoneIncoming)
- All header formats (TEXT, IMAGE, VIDEO, DOCUMENT, LOCATION) with proper placeholders
- Variable highlight states: filled shows green dotted underline, unfilled shows amber `{{n}}` chip
- 14 new tests (9 renderer + 5 component) all green
- Backward-compatible with existing template-studio.tsx via `variableValues` deprecated alias

### PR #316 — feat(templates): visual WhatsApp template builder (3-pane)
- `packages/domain/src/whatsapp/{template.ts, template-validator.ts}` — full WaTemplate type + zod validator (13 tests)
- 7 editors at `apps/app/components/template-builder/editors/`:
  - `header-text-editor.tsx` — 60-char counter + variable insert
  - `header-media-editor.tsx` — format select (IMAGE/VIDEO/DOCUMENT/LOCATION) + handle input
  - `body-editor.tsx` — 1024-char counter, rich-format buttons (Bold/Italic/Strike/Mono), sample variables block
  - `footer-editor.tsx` — 60-char counter, rejects `{{}}` placeholders with red error
  - `buttons-editor.tsx` — DropdownMenu split "Add button" with 7 types, per-type forms, category-aware caps
  - `variable-panel.tsx` — right-pane K/V for detected variables (positional + named modes)
  - `component-tree.tsx` — left-pane HEADER/BODY/FOOTER/BUTTONS add/remove
- `template-builder-shell.tsx` — 3-pane `ResizablePanelGroup` with top toolbar (name/language/category/parameter-format), Save-draft, emerald Submit-for-review
- API routes: `GET/POST /api/templates`, `GET/PUT/DELETE /api/templates/[id]`, `POST /api/templates/[id]/submit`
- Submit route calls Meta Graph `POST /{WABA_ID}/message_templates` via vault token, maps error codes 100/190 to friendly messages, stores `meta_template_id` + status
- Migration `20260417040000_template_builder.sql` adds `parameter_format` column to `templates`
- `/templates/new` and `/templates/[id]/edit` routes; templates-workspace list links updated
- Smoke test renders shell with seeded body, populates sample value, asserts preview updates

### PR #317 — feat(journeys): graphical journey editor with React Flow
- `packages/domain/src/journeys/` — types + zod validator + 9 node kinds with full config schemas
- `validateJourneyGraph` enforces: exactly one trigger, no dangling edges, DFS cycle detection, every path terminates at End node
- 9 node components at `apps/app/components/journey-editor/nodes/` — 256px cards with left-rail accent per kind (emerald/amber/blue/purple/orange/neutral)
- Canvas (`@xyflow/react` v12): drag-drop from palette, `screenToFlowPosition`, MiniMap + Controls, dot background, animated edges
- Inspector: per-kind config forms for all 9 node types (JSON textareas for complex configs like condition predicates)
- Shell: 3-pane `ResizablePanelGroup` (280/flex/360), top command bar (journey name + Validate + Publish), 2s debounced autosave with `Saving…`/`Saved` chip
- Routes: `/journeys/new` (creates draft with seed Trigger→End graph, redirects), `/journeys/[id]` (editor)
- API: `GET/POST /api/journeys`, `GET/PUT/DELETE /api/journeys/[id]`, `POST /api/journeys/[id]/publish`
- Publish pipeline: client-side validation → server re-validates → snapshot to `journey_versions` → status='published'
- Migration `20260417050000_journey_graph.sql` adds `'published'` enum value, `description` column, `journey_versions` table with workspace RLS
- Journeys list now links each row to `/journeys/[id]` + "New journey" CTA

## 📚 Research artifact

`planning/design/2026-04-17-whatsapp-template-flow-research.md` (2,764 words). Grounded in Meta Cloud API v25 docs (templates, components, Flows JSON v7.1, Flow button linkage). Section 1 has TypeScript types ready to paste; Section 2 has exact WhatsApp bubble visual spec; Section 3 summarizes Flow JSON schema; Section 4 defines ElevenLabs-style graph editor visual spec; Section 5 enumerates 9 journey node types; Section 6 defines the API contracts. This doc IS the source of truth the three PRs consumed.

## 🧾 Linear closures (9 issues moved to Done)

- **BORD-184** — Visual WhatsApp Template Studio
- **BORD-183** — Live WhatsApp template renderer
- **BORD-195** — Journey graph editor (replaces old static journeys workspace)
- **BORD-32** — React Flow evaluated + adopted (`@xyflow/react` v12)
- **BORD-99** — WhatsApp Flows builder planning (journey editor supports `send_flow` nodes referencing Meta Flows)
- **BORD-33** — Minimal canvas with trigger/condition/wait/send_template/tag nodes
- **BORD-29** — Minimal journey node set defined
- **BORD-30** — Typed schema validation via `validateJourneyGraph`
- **BORD-31** — Publish/draft/version semantics via `journey_versions` table

## 🛠 CI unblockers

- `/settings/assets` → `/settings/channel` link fix (dead-link audit)
- Biome `organizeImports` on 4 files (template builder side)
- Biome `noStaticElementInteractions` suppressions on drag-drop canvas + palette (journey side)

## 📊 State at handoff

- `main` at v0.7.0 with all three PRs merged
- Vercel: switchbord-app, switchbord-api, switchbord-web all **Ready**
- Production `app.switchbord.ai` responds with updated shell + new routes `/templates/new`, `/journeys/[id]` live
- New migrations `20260417040000_template_builder.sql` and `20260417050000_journey_graph.sql` shipped but not yet pushed to production Supabase (still blocked by the `.env.local` parser issue — BORD-210 tracks)

## 🧭 Open questions / follow-up

1. **Production migration push** — BORD-210 remains blocked by the supabase CLI `.env.local` parsing issue. Next session can resolve via a clean env file fork.
2. **Canvas e2e test** — currently `describe.skip()` because React Flow needs a real browser. Playwright wiring is a natural follow-up.
3. **Asset picker wiring** — template builder's header-media-editor currently points to `/settings/channel` since a dedicated asset library route doesn't exist yet. Worth a small PR to build a picker dialog.
4. **Flow integration depth** — journey's `send_flow` node accepts a `flowId` string but we haven't yet built the UI to pick from the operator's published Meta Flows. Matches the research doc §3 but UX is TODO.
5. **Template testing sandbox** — "Send test template" button would make the builder feel complete. One-off POST to Meta's send endpoint with a hardcoded recipient. Low effort, high satisfaction.
