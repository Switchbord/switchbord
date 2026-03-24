# Developer Experience Brief

This file is the execution brief for the developer-first shell and API ergonomics work.

It exists to keep the current UI and DX direction compact, actionable, and tied to Linear.

## Objective

Build a developer-grade WhatsApp control plane that is:

- sidebar-first
- scope-aware
- API-legible
- safe to automate against
- dense without becoming opaque

The product should feel closer to a control plane than a dashboard brochure.

## Shell principles

### 1. Sidebar first

The main application shell should use the shared shadcn sidebar primitives already present in `packages/design-system`.

The sidebar should own persistent navigation and hierarchy.
The top bar should be demoted to utilities only.

### 2. Utility row, not top navigation

Inside the content inset, keep a compact utility row for:

- command/search
- environment badge
- quick actions
- docs/developer shortcuts
- user controls

Do not let the utility row become a second competing navigation system.

### 3. Stable information scent

The primary navigation should stay stable across pages:

- Workspace
- Messaging
- Customers
- Automations
- Events
- Runtime
- Developers
- Settings

Sub-navigation can live in:

- grouped sidebar sections
- page tabs
- right-side detail panels

### 4. Scope is always visible

Workspace and environment context should be visible in the shell.

Destructive or privileged surfaces should clearly show which workspace and environment they affect.

## UI composition rules

- Build shared UI from `packages/design-system`.
- Prefer composition over custom wrappers.
- Use `FieldGroup`, `Field`, `FieldLabel`, `FieldDescription`, and `FieldError` for forms.
- Use full `Card` composition.
- Use semantic tokens, not raw colors.
- Use `gap-*`, not `space-*`.
- Keep scanability high and ornament low.

## Product-model principles

### 1. Separate human workflows from platform contracts

The operator app is one surface.
The platform APIs are separate surfaces.

### 2. Separate read/data access from management/control access

The platform should move toward:

- **Data API**
  - read-oriented access to conversations, messages, contacts, templates, runtime, audit, and webhook/event state
- **Management API**
  - mutation-oriented access to workspaces, channels, credentials, users, roles, flags, journeys, campaigns, and template sync controls

### 3. Separate credential types

The platform should move toward a key hierarchy:

- publishable/session key
- data API key
- management API key
- webhook signing secret
- provider/channel secrets

This should be reflected in both docs and app IA.

## Immediate shell target

### Sidebar groups

- `Inbox`
- `Customers`
  - `Contacts`
  - `Segments`
  - `Tags`
- `Automations`
  - `Journeys`
  - `Campaigns`
  - `Templates`
- `Events`
  - `Webhooks`
  - `Deliveries`
  - `Replays`
- `Runtime`
  - `Queue`
  - `Dispatch`
  - `Provider health`
- `Developers`
  - `API overview`
  - `Data API`
  - `Management API`
  - `API keys`
  - `SDKs`
  - `Webhooks`
- `Settings`
  - `Workspace`
  - `Environments`
  - `Channels`
  - `Team and roles`
  - `Feature flags`
  - `Audit`

## Immediate execution rules

1. Replace the current top navigation shell with a sidebar shell.
2. Keep page title and description in the content area, not in the sidebar.
3. Add developer surfaces as first-class application destinations, not just docs links.
4. Mirror the product hierarchy in docs and API naming.
5. Avoid one omnipotent API or one omnipotent API key.
6. Fix the current shadcn `components.json` breakage before relying on the CLI for more shared UI work.

## Linear mapping

This brief should map to one dedicated Linear project with issues for:

- sidebar-first shell
- workspace/environment shell context
- developer surface IA
- data API vs management API split
- credential hierarchy
- shadcn configuration repair
