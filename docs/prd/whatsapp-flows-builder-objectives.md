# WhatsApp Flows Builder Project Objectives

Status: Draft
Owner: Product + Engineering
Last updated: 2026-04-12
Primary reference: `docs/research/whatsapp-flows-reference-patterns.md`

## Product outcomes

1) Build, validate, publish, and monitor production-safe WhatsApp Flows from Switchbord.
2) Prevent invalid Flow JSON before upload (shift-left validation).
3) Reduce time-to-publish for a new flow from hours to <30 minutes.
4) Provide lifecycle safety (draft/publish/deprecate/clone) with auditability.

## Basic starter section (ship first)

These are intentionally simple, high-utility flows to validate builder quality and operator ROI before advanced logic.

### B-01 Quote follow-up consent -> PDF quote
Template flow:
- Prompt: "Confirm you are interested in receiving the quote we discussed on call."
- Options: `Yes`, `Opt out`
- If `Yes` -> send quote PDF/link
- If `Opt out` -> set opt-out marker and stop
Acceptance criteria:
- Completion payload captures explicit consent/decline choice.
- Opt-out path updates subscriber state and blocks future promotional sends.
- Quote asset link/PDF is delivered and delivery status is tracked.

### B-02 Flight check-in reminder
Template flow:
- Prompt: "Reminder: you have a flight tomorrow. Do you want to check in?"
- Options: `Yes`, `Opt out`
- If `Yes` -> send check-in link
Acceptance criteria:
- Link is parameterized per passenger/booking and expires safely.
- Opt-out path persists and is respected in future reminders.
- Event telemetry logs click-through and completion outcomes.

### B-03 Installment payment reminder
Template flow:
- Prompt: "Reminder: your installment payment is due tomorrow. Would you like the payment link?"
- Options: `Yes`, `Opt out`
- If `Yes` -> send payment link
Acceptance criteria:
- Link is generated per invoice/account and cannot be replayed cross-user.
- Flow stores reminder acknowledgement result.
- Opt-out path suppresses future non-transactional nudges.

### B-04 Payment receipt follow-up
Template flow:
- Prompt: "We have received your latest payment. Would you like your receipt?"
- Options: `Yes`, `No`, `Opt out`
- If `Yes` -> send receipt document/link
Acceptance criteria:
- `Yes/No/Opt out` are all represented in final payload schema.
- Receipt document lookup is idempotent and auditable.
- Opt-out is applied only to promotional follow-ups, not mandatory transactional notices.

## Journey taxonomy backlog (three columns)

### Acquisition
- Bullseye
- Click-to-Message Ads
- Add-user
- Subscriber Collection
- Calendar Alt-2
- Appointment booking
- Clipboard Check
- Lead qualification

### Conversion
- Wand Magic
- Product recommendations
- Shopping Cart-2
- Abandoned cart
- Dolly Flatbed
- Back-in-stock
- Comments icon
- FAQ automation
- Calendar Star
- Campaigns

### Retention
- Comments icon
- Customer service
- Win-back icon
- Win-back
- User-in-out
- Referrals
- Icon-cake
- Special occasions
- Comment Alt Smile
- Reviews
- Paper-file
- Transactional updates

## Objectives with acceptance criteria

### FB-01 Canonical flow domain model
Objective: Define first-class entities for Flow, FlowVersion, Screen, Route, Component, Action, ValidationIssue, PublishAttempt.
Acceptance criteria:
- Type-safe model exists in shared domain package with runtime validators.
- Supports lifecycle states: DRAFT, PUBLISHED, DEPRECATED, THROTTLED, BLOCKED.
- Supports per-version metadata (`flow_json_version`, `data_api_version`).

### FB-02 Version capability matrix
Objective: Encode feature gates by Flow JSON version (components/actions/properties).
Acceptance criteria:
- Matrix file covers all builder-exposed features with min-version rules.
- UI hides/disables unsupported features and displays "why disabled".
- Automated tests verify at least 20 version-gating scenarios.

### FB-03 Static validation engine
Objective: Implement local preflight validator mirroring Meta static validation classes.
Acceptance criteria:
- Validator catches routing, terminal/footer, naming, and payload-shape violations.
- Returns structured issues with `path`, `severity`, `code`, `message`.
- Prevents publish action when blocker issues exist.

### FB-04 Error normalization layer
Objective: Normalize Meta Flows API/endpoint/webhook error taxonomies into Switchbord error codes.
Acceptance criteria:
- Mapping covers validation errors + runtime flow errors + endpoint timeout classes.
- UI displays actionable remediation copy for top 15 errors.
- Unknown errors are safely bucketed and telemetry-tagged.

### FB-05 Flow JSON compiler
Objective: Compile editor state to deterministic Flow JSON output.
Acceptance criteria:
- Same input model produces byte-stable JSON output.
- JSON size check enforces <10 MB hard limit.
- Compiler test suite includes golden snapshots for >=15 representative flows.

### FB-06 Import/parser pipeline
Objective: Parse existing Flow JSON into editable graph state.
Acceptance criteria:
- Round-trip import -> compile preserves semantics for supported constructs.
- Unsupported constructs are flagged but not silently dropped.
- Parser returns non-fatal warnings with exact pointers.

### FB-07 Graph canvas foundation
Objective: Build visual flow canvas for screens/routes with constrained editing.
Acceptance criteria:
- Supports add/remove/reorder/rename screens.
- Route creation enforces no self-route and terminal reachability checks.
- Large-flow interaction remains responsive at 50 screens / 200 edges.

### FB-08 Routing guardrails
Objective: Enforce routing rules aligned to docs constraints.
Acceptance criteria:
- All active routes must terminate in terminal screen.
- Invalid graph edits are blocked in UI with immediate feedback.
- Route linter runs on every save and before publish.

### FB-09 Screen editor
Objective: Provide screen-level editor for title/layout/data/terminal semantics.
Acceptance criteria:
- Reserved screen IDs (e.g. SUCCESS) are blocked.
- Terminal screen requires completion-capable CTA pattern.
- Screen-level metadata updates propagate to preview and compiler instantly.

### FB-10 Component palette + inspector
Objective: Add component insertion and property editing with per-component constraints.
Acceptance criteria:
- Enforces max counts/lengths/options/media limits per component.
- NavigationList composition constraints are enforced.
- Property inspector supports dynamic bindings with validation.

### FB-11 Action builder
Objective: Build typed action editor for `navigate`, `complete`, `data_exchange`, `update_data`, `open_url`.
Acceptance criteria:
- Payload schema differs correctly by action type.
- `open_url` only accepts URL payload shape.
- Template/action tests cover version-gated behavior.

### FB-12 Data binding/expression editor
Objective: Support `${data.*}`, `${form.*}`, global `${screen.*}` refs and nested expressions.
Acceptance criteria:
- Autocomplete supports valid namespaces only.
- Invalid references are linted with exact field path.
- Expression preview provides type-check result (string/number/boolean/object).

### FB-13 Form model tooling
Objective: Support form initialization/error-message config and optional-form behavior by version.
Acceptance criteria:
- Form wrapper optionality follows selected version rules.
- Form-level init and error map are serializable to valid JSON.
- Validation prevents invalid field-type defaults.

### FB-14 Endpoint contract scaffolder
Objective: Generate endpoint contract scaffolds for endpoint-powered flows.
Acceptance criteria:
- Generates request/response schema stubs from current flow model.
- Includes timeout budget guidance and validation hooks.
- Supports local simulation with sample payloads.

### FB-15 Media upload contract support
Objective: Support PhotoPicker/DocumentPicker contract patterns and backend handling checklist.
Acceptance criteria:
- Builder enforces media limits and count bounds.
- Generated integration checklist includes decrypt/verify requirements.
- Contract tests include media metadata fields (`id`, `sha256`, mime).

### FB-16 Lifecycle operations panel
Objective: Provide managed lifecycle controls (create, clone, publish, deprecate, migrate).
Acceptance criteria:
- Published flow edits require explicit clone workflow.
- Deprecation flow requires confirmation and impact summary.
- Every lifecycle action is audit-logged with actor and timestamp.

### FB-17 Validation/publish pipeline
Objective: Implement staged publish flow (save asset -> validate -> publish).
Acceptance criteria:
- Validation issues surface before publish attempt.
- Publish succeeds only when no blocker issues remain.
- Pipeline retries transient API failures with bounded backoff.

### FB-18 Preview and share links
Objective: Add preview-link generation and managed expiry for stakeholder QA.
Acceptance criteria:
- Users can generate/copy/revoke preview links.
- Preview metadata (creator, createdAt, status) is visible.
- Access is scoped to workspace permissions.

### FB-19 Webhook ingestion for flows events
Objective: Ingest and store flows response/performance/status webhooks in typed schema.
Acceptance criteria:
- Supports FLOW_STATUS_CHANGE, CLIENT_ERROR_RATE, ENDPOINT_* and expiry warnings.
- Invalid webhook payloads are safely logged with triage status.
- UI timeline supports filtering by event type and flow.

### FB-20 Metrics ingestion + dashboard
Objective: Query and display key Flows metrics (error rate, latency, availability).
Acceptance criteria:
- Dashboard shows p50/p95 latency, error rate, and availability trends.
- Supports HOUR/DAY/LIFETIME views with valid date ranges.
- Metrics cards link back to affected flow versions.

### FB-21 Alerting policy engine
Objective: Define alert thresholds and escalation for flow health.
Acceptance criteria:
- Threshold policies configurable per workspace.
- Alerts deduplicated and rate-limited to avoid spam.
- Alert state transitions (open/ack/resolved) are tracked.

### FB-22 Security and authorization hardening
Objective: Enforce workspace and role-based access across all builder APIs.
Acceptance criteria:
- All write operations require active membership + appropriate role.
- Cross-workspace flow access tests are blocked by default.
- Sensitive fields/tokens are redacted from logs and telemetry.

### FB-23 Audit and compliance trail
Objective: Record immutable audit events for critical builder operations.
Acceptance criteria:
- Create/import/edit/publish/deprecate events are persisted.
- Audit records include actor, workspace, flow, version, diff summary.
- Export endpoint supports compliance review without exposing secrets.

### FB-24 Concurrency and conflict control
Objective: Prevent accidental overwrites in multi-operator editing.
Acceptance criteria:
- Save endpoint uses optimistic concurrency token/version.
- Merge conflict UX includes safe compare/reload actions.
- No silent overwrite when stale editor submits changes.

### FB-25 Autosave and recovery
Objective: Add resilient autosave with crash/session recovery.
Acceptance criteria:
- Dirty edits autosave every N seconds with debounce.
- Crash recovery restores last unsynced draft safely.
- Autosave failure states are visible and actionable.

### FB-26 Performance budgets
Objective: Keep builder fast with large/complex flows.
Acceptance criteria:
- Initial editor load <2.5s p95 for medium flow project.
- Editor interactions remain <100ms median for common actions.
- Background validation does not block typing/selection.

### FB-27 Accessibility baseline
Objective: Ship WCAG-aligned keyboard/screen-reader support.
Acceptance criteria:
- All controls reachable by keyboard, with visible focus states.
- ARIA labels/roles present for graph and inspector controls.
- Axe scan passes for core screens with zero critical issues.

### FB-28 Test strategy and quality gates
Objective: Add comprehensive test suite across compiler, validator, APIs, and UI.
Acceptance criteria:
- Unit coverage for compiler/validator/action mapping >=85% lines.
- Integration tests cover publish/deprecate/import round-trip.
- E2E smoke tests validate happy path + top 5 failure modes.

### FB-29 Template starter library
Objective: Provide reusable flow starters (lead capture, support triage, booking, consent).
Acceptance criteria:
- At least 6 starter templates ship with metadata and docs.
- Templates pass static validator out-of-box.
- Users can duplicate and customize without breaking constraints.

### FB-30 Migration assistant
Objective: Help upgrade flows between JSON versions safely.
Acceptance criteria:
- Detects incompatible constructs for target version.
- Suggests automatic rewrites where deterministic.
- Generates migration report with manual follow-ups.

### FB-31 Operations handoff and runbooks
Objective: Create incident/runbook docs for flows health and publish rollback.
Acceptance criteria:
- Runbooks exist for publish failure, throttled/blocked states, endpoint timeout spikes.
- On-call playbook links to dashboards and query commands.
- Simulated game-day performed and documented.

### FB-32 Rollout plan with feature flags
Objective: Roll out safely via staged flags and canary workspaces.
Acceptance criteria:
- Flags cover editor, publish pipeline, metrics, alerts.
- Canary cohort enabled first with defined exit criteria.
- One-click rollback disables builder writes without data loss.

### FB-33 Product analytics and success KPIs
Objective: Track product efficacy and reliability from launch.
Acceptance criteria:
- KPI dashboard includes: time-to-first-publish, validation failure rate, publish success rate, incident rate.
- Event schemas versioned and documented.
- No raw PII or message content in analytics payloads.

### FB-34 Documentation and developer onboarding
Objective: Ship comprehensive docs for operators and engineers.
Acceptance criteria:
- User docs: create/import/edit/validate/publish/deprecate.
- Engineering docs: architecture, schema, contracts, extension points.
- API examples included for top lifecycle operations.

### FB-35 Definition of Done (global)
Objective: Establish release bar for first GA-capable Flows Builder milestone.
Acceptance criteria:
- All P0/P1 objectives mapped to tracked tickets with owners/dates.
- Security review + threat model signed off.
- Reliability targets met for 2 consecutive weeks in canary.

## Suggested phased delivery

Phase A (Foundation): FB-01..FB-06, FB-22, FB-28
Phase B (Builder Core): FB-07..FB-13, FB-25, FB-27
Phase C (Lifecycle + Runtime): FB-14..FB-21, FB-23, FB-24
Phase D (Scale + Launch): FB-26, FB-29..FB-35

## Launch-ready minimum bar

- Foundation + Builder Core complete
- Validation/publish pipeline stable
- Security/authz + audit complete
- Webhook/metrics visibility operational
- Canary SLOs achieved and documented
