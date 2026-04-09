# Internal WhatsApp Platform PRD

## 1. Document Purpose

This document defines the product, engineering, architecture, delivery process, and rollout plan for building an internal replacement for Charles.

The target outcome is not a generic WhatsApp integration. The target outcome is a practical internal system that can replace Charles in our stack with minimal upstream churn, preserve business continuity, and then grow into a like-for-like internal platform.

This is a business continuity project. The design should favor:

- operational predictability
- minimal dependency on external SaaS control planes
- explicit auditability
- typed interfaces
- stable migration and rollback paths
- narrow, reviewable pull requests

This is not a design-led project. Use the default `next-forge` and `shadcn/ui` component approach. Do not spend time on visual exploration unless it is required for operator usability.

## 2. Context

Charles appears to provide a layered WhatsApp operating environment rather than a single API surface. Based on currently available documentation, the main Charles capabilities relevant to us are:

- contacts and subscriber state
- event-triggered journeys
- operator conversations
- template-aware outbound messaging
- integrations with upstream systems
- WhatsApp-specific operational handling

If Charles becomes unavailable or commercially non-viable, we need our own internal control plane.

The replacement must therefore own:

- inbound Meta webhooks
- outbound message dispatch
- template registry and send rules
- conversation state
- contacts and subscription state
- event ingestion and automation runtime
- operator inbox
- admin configuration
- observability and audit

## 3. Strategic Framing

This project is the worst form of buy-then-build:

- the incumbent product already shaped internal expectations
- the external dependency now creates continuity risk
- we need enough parity to replace it
- we cannot justify an open-ended platform build with vague scope

So the correct approach is:

1. Build an internal compatibility layer first.
2. Replace the narrowest critical surfaces first.
3. Keep the provider integration boring and durable.
4. Add operator tooling and automation incrementally.
5. Treat every phase as production infrastructure, not as a prototype.

## 4. Design Principles

### 4.1 Core Principles

- Use a fully typed TypeScript codebase end to end.
- Keep the frontend in a `next-forge`-style Turborepo layout.
- Use Supabase as the system of record for application state, auth, storage, and realtime coordination.
- Use Vercel for the operator-facing frontend.
- Do not force Vercel or Next.js request handlers to own durable webhook ingestion and queue workers.
- Keep a separate control-plane runtime for ingestion, dispatch, retries, and reconciliation. *(Note: as of the alpha deployment decision, `apps/api` on Vercel is the canonical ingress owner. `apps/control-plane` remains in the repo for future multi-tenant/hosted use but is not the active ingress surface. See `docs/ALPHA_DEPLOYMENT.md`.)*
- Prefer compatibility shims over broad upstream rewrites.
- Prefer explicit SQL schemas and generated types over hidden runtime shape drift.
- Make every public and internal interface documented.
- Every feature lands through a pull request with tests, hardening, and docs.

### 4.2 Cultural Fit Principles

The repo should feel culturally consistent with `gb-travio-webhooks`.

That means:

- explicit repository purpose
- strict typing
- low magic
- direct documentation
- auditable CI/CD
- adversarial review notes kept in-repo
- release discipline
- operational runbooks written as part of the work

It does not mean the repo must stay tiny. It means the repo must stay understandable.

## 5. External Platform Facts That Shape The Build

These facts directly affect architecture.

### 5.1 Meta / WhatsApp Platform

The WhatsApp Cloud API is hosted by Meta and uses Graph API conventions. Businesses interact through resources including Business Portfolios, WhatsApp Business Accounts, business phone numbers, templates, messages, and webhooks. Cloud API access uses Graph permissions and access tokens; sending and receiving require `whatsapp_business_messaging`, while template and phone-number management also require `whatsapp_business_management`. API versions are retired on a time cycle, so version pinning and scheduled upgrades are not optional. citeturn8search0

Meta treats webhooks as a primary integration surface: inbound user messages arrive by webhook, and outgoing delivery status updates also arrive by webhook. Meta recommends webhook infrastructure sized for concurrent delivery, with capacity for roughly 3x outgoing message traffic in status webhooks plus inbound traffic, target median latency under 250 ms, less than 1% over 1 second, and retries for failed webhook deliveries for up to 7 days with exponential backoff. citeturn8search0

Cloud API throughput is per registered business phone number. Meta documents up to 80 messages per second by default and up to 1,000 mps through automatic upgrade, subject to messaging limits and business quality requirements. There is also a pair rate limit for the same recipient: roughly 1 message every 6 seconds by default, with burst behavior and retry guidance. citeturn8search0

Template messages require approved templates. Meta positions templates as the restricted but reviewable outbound mechanism, while webhooks and free-form messaging are tied to conversational state and provider policy. This means the platform must own template lifecycle visibility, send eligibility checks, and provider error handling. citeturn8search0

### 5.2 Supabase Realtime

Supabase recommends Broadcast rather than Postgres Changes for scalability and security-sensitive production realtime use cases. Private channels with authorization are the production posture. Postgres Changes remain simpler but do not scale as well and can impose heavy authorization work on the database as subscriber counts grow. citeturn0search9turn11commentary0

Realtime authorization is driven by RLS policies on `realtime.messages`, with permissions computed when a client joins a private channel. Complex RLS rules can increase join latency. This means realtime topics must be designed deliberately and the platform must avoid casual fan-out patterns. citeturn11commentary0

### 5.3 next-forge

`next-forge` is a production-grade Turborepo template for Next.js apps. Its structure guidance is clear: apps should be self-contained and independently deployable, packages should isolate shared logic, each app should own its own `env.ts`, and shared packages should be kept self-contained with explicit boundaries. That structure fits this project well because we need separate operator UI, docs, shared contracts, and at least one non-frontend runtime. citeturn1view0turn2view0

## 6. Primary Goal

Build an internal WhatsApp operations platform that can replace Charles in our stack, with:

- drop-in compatibility where possible
- operator usability for support and campaign teams
- durable control over data, templates, contacts, and audit logs
- explicit migration and cutover procedures

## 7. Success Criteria

The project is successful when:

- inbound Meta webhooks terminate on our infrastructure
- outbound sends to customers originate from our platform
- operator teams can manage conversations without Charles
- at least the critical Charles-triggered business workflows run against our platform
- all relevant state is stored under our control
- upstream systems can switch with minimal change
- auditability and replay are better than the incumbent state

## 8. Non-Goals

These are not first-wave goals:

- custom visual design work
- public marketing site work beyond a placeholder
- speculative AI features
- broad multi-channel support beyond WhatsApp
- complex no-code automation builder in the first release
- productized external tenancy unless explicitly required

## 9. Hard Assumptions

These assumptions are used throughout the plan unless changed:

- we are building primarily for internal operations, not an external multi-tenant SaaS
- a WhatsApp Business Account and phone number can be placed under our operational control
- we can provision a dedicated Node runtime in addition to Vercel and Supabase
- the operator UI can remain relatively plain if it is fast and correct
- migration can be staged with dual-run or shadow validation before cutover

## 10. Critical Unknowns

These are the main gating questions.

### 10.1 Asset Ownership

We need immediate confirmation on:

- who owns the Business Portfolio
- who owns the WABA
- who owns the phone numbers
- who owns message templates
- whether Charles is only an app/integration on assets we own, or the asset owner itself

If we do not own the WABA, phone number, or templates, the migration plan changes materially.

### 10.2 Data Extraction

We need clarity on:

- contact export availability
- subscriber status export availability
- conversation history export availability
- template export availability
- journey/flow definition exportability
- integration configuration exportability

### 10.3 Required Parity

We need a decision on whether first-wave parity includes:

- only inbound/outbound messaging and inbox
- templates and manual campaigns
- event-triggered journeys
- segmentation
- analytics
- AI assist

## 11. Replacement Strategy

The correct replacement strategy is:

### 11.1 Phase Order

1. Provider and data control
2. Compatibility API layer
3. Core message ledger and webhook runtime
4. Operator inbox
5. Template and contact management
6. Event triggers and automation
7. Campaigns and segmentation
8. Advanced parity and connector breadth

### 11.2 Compatibility First

Do not start by redesigning all internal callers.

Instead:

- build a Charles-compatible compatibility shim
- preserve the request contracts used by existing upstream systems where feasible
- map those compatibility calls into our internal message, contact, and automation domain

This gives us:

- less upstream churn
- faster cutover
- cleaner rollback
- smaller initial blast radius

## 12. Product Scope

## 12.1 Mandatory Capabilities

### A. Provider Integration

- WABA setup guidance
- phone number registration support
- token and permission management
- webhook verification and ingestion
- outbound message send orchestration
- status reconciliation
- media upload and reference management

### B. Contacts and Subscriber State

- contact creation and update
- external reference IDs
- phone-number normalization
- subscriber state
- tags, lists, segments
- attributes for personalization
- merge and duplicate handling rules

### C. Conversation Management

- conversation list
- conversation detail thread
- message composer
- template send from thread
- free-form send controls when eligible
- assignment, status, and notes
- internal activity timeline

### D. Templates

- template registry mirror
- approval state visibility
- locale support
- variable schema
- preview and validation
- safe send checks

### E. Event and Automation Layer

- event ingestion endpoint(s)
- journey trigger compatibility endpoint(s)
- automation runtime
- flow definitions and versions
- audit trail for executions

### F. Campaigns and Audiences

- static lists
- segments
- campaign targeting
- send scheduling
- throttling
- campaign-level reporting

### G. Admin and Operations

- runtime health
- queue depth visibility
- replay tools
- rejected webhook inspection
- audit logs
- role-based access
- environment-safe configuration

## 12.2 Optional Capabilities

- AI drafting or assist
- advanced catalog/product experiences
- advanced CRM connector UI
- content approval workflows

## 13. Architecture Overview

## 13.1 High-Level Topology

Recommended topology:

- `apps/app` on Vercel for operator/admin UI
- `apps/docs` on Vercel for internal docs
- `apps/storybook` optional but recommended for operator UI primitives
- `apps/api` on Vercel as the canonical ingress owner for webhook reception and provider-facing HTTP surfaces
- `apps/control-plane` as a Node service retained for future multi-tenant/hosted control-plane use (not the active ingress surface — see `docs/ALPHA_DEPLOYMENT.md`)
- `apps/worker` as a Node service for asynchronous jobs and reconciliation
- Supabase for Postgres, Auth, Storage, Realtime, SQL functions, and row-level access control

The worker runtime is logically separated from the frontend from day one. `apps/api` owns ingress; `apps/control-plane` is retained for future architectural options.

## 13.2 Why Not Frontend-Only On Vercel

Do not put the core webhook and queue ownership on Vercel request handlers.

Reasons:

- durable retries and dispatch loops need a stable worker model
- Meta webhook bursts need tight operational control
- pair rate limiting and throughput shaping require explicit queue ownership
- reconciliation and replay are cleaner in a dedicated service

Vercel remains correct for the operator UI. *(In the current architecture, `apps/api` on Vercel handles webhook ingress; durable queue ownership and dispatch live in `apps/worker` on Railway.)*

## 13.3 Why Not Supabase Edge Functions Alone

Do not make Edge Functions the only control-plane runtime.

They are useful for:

- narrowly scoped internal callbacks
- lightweight administrative tasks
- SQL-adjacent helper endpoints

They are not the right sole substrate for:

- all webhook ingestion
- all dispatch retries
- all sequencing and throttle control
- full provider reconciliation loops

The platform should be Supabase-first, but not Supabase-only.

## 14. Monorepo Shape

Recommended repository layout:

```text
/
  apps/
    app/                 # operator/admin Next.js app
    docs/                # internal docs site
    storybook/           # component workshop
    api/                 # canonical webhook ingress + provider-facing HTTP (Vercel)
    control-plane/       # retained for future multi-tenant/hosted use (not active ingress)
    worker/              # dispatch/reconciliation jobs
  packages/
    ui/                  # shared shadcn wrappers and primitives
    auth/                # auth helpers and RBAC helpers
    config/              # typed env parsing and config composition
    database/            # generated DB types and SQL access helpers
    domain/              # domain types, DTOs, Zod schemas
    whatsapp/            # provider client and model adapters
    events/              # internal event contracts and handlers
    observability/       # logging, tracing, metrics helpers
    testing/             # shared test fixtures and harnesses
  supabase/
    migrations/          # SQL migrations
    seed/                # non-production seed scripts
    functions/           # small edge/helper functions only where useful
  docs/
    CICD.md
    CHARLES_FEATURE_MATRIX.md
    PLATFORM_ARCHITECTURE.md
    WEBHOOK_SPEC.md
    INTERNAL_API_SPEC.md
  planning/
    linear/
      BACKLOG.yaml
      OPERATING_MODEL.md
      PROJECT_BRIEF.md
```

## 15. Domain Model

The platform should model the domain explicitly.

## 15.1 Core Entities

- `Tenant`
- `Brand`
- `OperatorUser`
- `RoleAssignment`
- `WabaAccount`
- `BusinessPhoneNumber`
- `ProviderCredential`
- `Contact`
- `ContactIdentity`
- `SubscriberStatus`
- `Segment`
- `List`
- `Conversation`
- `ConversationParticipant`
- `Message`
- `MessageSendAttempt`
- `MessageStatusEvent`
- `Template`
- `TemplateVersion`
- `TemplateLocale`
- `Campaign`
- `CampaignRecipient`
- `Journey`
- `JourneyVersion`
- `JourneyRun`
- `InboundEvent`
- `WebhookEnvelope`
- `WebhookRejection`
- `MediaAsset`
- `AuditLog`
- `IntegrationCredential`
- `FlowTriggerAlias`

## 15.2 Design Rules

- Messages and statuses must be append-oriented, not overwrite-only.
- Contact identities must support external IDs plus normalized phone numbers.
- Conversations are derived from message flow plus business rules, not from fragile client state.
- Templates must be versioned locally even if Meta exposes them as mutable provider resources.
- Journey definitions must be versioned and immutable once published.

## 16. Database Design Principles

- Postgres is the source of truth.
- Raw provider payloads are retained for forensics, with explicit retention and redaction policy.
- Write models and read models may diverge where operationally useful.
- RLS must exist for operator-facing tables.
- Internal worker tables may be isolated in service-only schemas.
- Use append-heavy ledger tables for delivery, statuses, and audit.
- Do not rely solely on provider state for support investigations.

## 16.1 Required Schemas

Recommended schema split:

- `public` for operator-facing and product-facing entities
- `provider_meta` for provider resource mirrors and raw integration artifacts
- `internal_ops` for queues, outbox, locks, and worker state
- `audit` for immutable security and operator action logs

## 16.2 Minimum Persistence Surfaces

- contact ledger
- conversation ledger
- message ledger
- send attempt ledger
- webhook envelope retention
- rejection retention
- campaign execution ledger
- journey execution ledger
- audit log
- config versioning

## 17. Realtime Strategy

Use Supabase Realtime deliberately.

## 17.1 What Realtime Is For

- conversation thread updates
- assignment changes
- operator presence if needed
- campaign progress dashboards
- queue and runtime dashboards

## 17.2 What Realtime Is Not For

- primary durable workflow execution
- webhook sequencing
- provider status reconciliation
- business-critical fan-out guarantees

## 17.3 Recommended Realtime Pattern

- use Broadcast for operator updates
- use private channels only
- define topic naming rules upfront
- keep Presence optional and minimal
- do not use Postgres Changes as the main operator scaling path

Suggested topic examples:

- `tenant:{tenantId}:conversation:{conversationId}`
- `tenant:{tenantId}:campaign:{campaignId}`
- `tenant:{tenantId}:runtime:queues`

## 18. Provider Integration Model

## 18.1 Meta Resource Model

The build must explicitly support:

- Meta app context
- Business Portfolio context
- WABA context
- business phone number context
- templates bound to WABA
- webhooks and status callbacks
- token and permission lifecycle

This cannot be treated as a single API key integration.

Important modeling implication:

- webhook subscription is effectively WABA-scoped
- most operator state should map to `tenant + phone_number_id`
- provider credentials need explicit ownership and scope metadata

## 18.2 Provider Client Responsibilities

The provider adapter package must own:

- API version pinning
- token injection
- token-type awareness
- permission/scope awareness
- Graph version pinning
- request typing
- provider error normalization
- idempotency metadata where possible
- rate-limit interpretation
- send result normalization
- template API wrappers
- media upload helpers
- mark-as-read helpers
- phone-number and WABA metadata fetches

The provider client must support the current practical send families:

- text
- template
- media
- interactive
- reaction
- contacts
- location
- sticker

The operator and internal APIs must not expose raw provider payload construction directly. They should call internal typed commands such as:

- `sendFreeformMessage`
- `sendTemplateMessage`
- `sendInteractiveList`
- `sendReplyButtons`
- `sendMediaMessage`
- `markConversationRead`

## 18.3 Provider Runtime Responsibilities

The control plane must own:

- verified webhook ingest
- fast ACK path
- raw payload retention
- normalization to internal events
- retry-safe dispatch
- pair-rate-limit shaping
- throughput shaping per phone number
- status reconciliation
- conversation eligibility checks
- template drift detection

The control plane must treat webhooks as the primary source of inbound user activity and delivery-state truth, not as a secondary convenience.

## 19. Compatibility Layer

This is mandatory.

Build internal endpoints that preserve currently known Charles-facing shapes where useful.

## 19.1 Compatibility Surfaces

Initial compatibility candidates:

- journey trigger endpoint
- contact update endpoint
- event-ingest endpoint

Representative compatibility shapes:

- `POST /webhooks/v0/rest-trigger/...`
- `PUT /api/v1beta/contact/`
- partner-style inbound webhook endpoints

The compatibility layer should:

- accept the old shape
- validate it strictly
- translate it to internal commands/events
- return an intentional compatibility response
- emit deprecation telemetry per caller

## 19.2 Compatibility Policy

- compatibility is for migration
- compatibility is versioned
- compatibility gets observability
- compatibility is not the long-term core domain model

## 20. Functional Requirements

## 20.1 Contact Management

The system must:

- create and update contacts
- support external reference IDs
- normalize and validate E.164 phone numbers
- retain attribute history for critical fields where needed
- support bulk import
- support suppression and blocklist state
- support provenance tracking per field

Acceptance criteria:

- operators can find a contact by phone, external ID, or email
- API clients can update contact properties without bypassing audit
- duplicate handling rules are explicit

## 20.2 Subscriber State

The system must:

- track subscription/eligibility state
- separate marketing eligibility from general identity
- record source and timestamp of changes
- expose subscriber state to campaigns and journeys

## 20.3 Conversations

The system must:

- group messages into operator-usable threads
- show inbound and outbound timeline
- display delivery/read/failure status
- allow operator notes and assignment
- support internal tags and status
- retain provider IDs and raw payload tracebacks
- allow mark-as-read semantics where appropriate
- surface interactive replies as structured conversation events, not only plain text

The system must keep the following conversation-level facts available:

- last inbound timestamp
- last outbound timestamp
- send eligibility state
- assignee
- unread state
- provider conversation/session signals where available

## 20.4 Outbound Messaging

The system must:

- support free-form sends when allowed
- support template sends
- support media sends
- support interactive sends
- validate payloads before queueing
- queue before dispatch
- reconcile all sends against status webhooks

The system should store, at minimum:

- internal outbound intent ID
- provider message ID
- tenant ID
- phone number ID
- contact ID
- `wa_id` where applicable
- send mode
- payload hash
- template name/version/language when applicable
- current delivery state
- last status timestamp

## 20.5 Templates

The system must:

- mirror provider template metadata
- support locale-aware variable validation
- expose approval state
- block or flag invalid send attempts
- show template status drift

The local template registry must store, at minimum:

- provider template identifier
- name
- language
- category
- approval status
- component schema
- parameter schema
- button metadata
- sync timestamp
- owning WABA / phone number scope as needed

## 20.6 Campaigns

The system must:

- define audience target
- create recipient snapshots
- schedule sends
- throttle sends
- pause/resume/cancel
- report progress and outcomes

## 20.7 Journeys / Automations

The system must:

- accept external trigger events
- map those events to journeys
- version journeys
- support simple node-based runtime execution
- record every run with status and audit

The initial journey engine should be operationally simple. Avoid an ambitious drag-and-drop editor before the runtime is correct.

## 20.8 Admin

The system must:

- manage tenant/brand configuration
- store provider settings
- rotate credentials safely
- manage feature flags
- expose runtime diagnostics

## 21. Operator UX Requirements

## 21.1 UI Priorities

- fast inbox
- low cognitive load
- good search
- clear state labeling
- obvious failures
- minimal surprise

## 21.2 UI Modules

- inbox list
- conversation detail
- contact drawer
- template send modal
- campaign dashboard
- journey dashboard
- webhook/runtime diagnostics
- admin settings

## 21.3 Do Not Build Early

- pixel-perfect custom design system
- fully custom rich-text tooling
- elaborate collaboration gimmicks

## 22. Security Requirements

- all operator access authenticated
- strict RBAC
- least privilege for service roles
- no provider secrets in frontend environments
- signed or verified webhooks
- raw payload retention controls
- explicit PII retention policy
- immutable audit trail for critical actions
- environment isolation between dev, staging, prod

## 22.1 Threats To Design For

- replayed webhooks
- malformed webhooks
- duplicate webhook deliveries
- out-of-order message statuses
- provider token expiration
- credential leakage
- operator mis-send
- double-send due to retry bugs
- cross-tenant leakage
- unbounded campaign fan-out
- message flood to same recipient triggering pair limits
- stale template IDs and approval drift
- scope-mismatched credentials that can send but cannot manage templates
- operator confusion around free-form versus template-eligible sends

## 23. Observability Requirements

The platform must support:

- structured JSON logs
- request IDs
- event IDs
- message IDs
- correlation IDs spanning inbound event to send attempt to status
- queue metrics
- per-phone-number rate metrics
- webhook latency metrics
- delivery/failure metrics
- campaign progress metrics
- worker health metrics
- per-phone-number throughput consumption
- per-recipient pair-rate backoff events
- template validation failure counts

Minimum dashboards:

- webhook ingest health
- outbound queue and dispatcher health
- delivery status trend
- error-code distribution
- template failure distribution
- campaign execution summary

## 24. Documentation Requirements

The repo must always contain:

- `README.md`
- `docs/CICD.md`
- `docs/PLATFORM_ARCHITECTURE.md`
- `docs/WEBHOOK_SPEC.md`
- `docs/INTERNAL_API_SPEC.md`
- `docs/CHARLES_FEATURE_MATRIX.md`
- `planning/linear/README.md`

Each feature PR must update docs if it changes runtime behavior, public interfaces, storage, or operational assumptions.

## 25. Repository Standards

## 25.1 Language and Type System

- TypeScript only
- `strict: true`
- no implicit `any`
- boundary validation with Zod
- generated database types checked into the repo or generated deterministically in CI

## 25.2 Code Style

- prefer simple functions over decorative abstraction
- keep comments for non-obvious logic
- avoid framework magic where plain TypeScript is clearer
- group modules by concern
- keep environment parsing typed and centralized

## 25.3 Testing Layers

- unit tests for pure logic
- integration tests for DB and provider adapter behavior
- contract tests for webhook and compatibility surfaces
- Playwright tests for operator-critical UI paths
- adversarial tests for failure and replay behavior

## 26. CI/CD Principles

This should be best-in-class and still readable.

## 26.1 Branching And Protection

- use a protected default branch
- require at least one approving review
- require all required checks
- block direct pushes except for tightly controlled admin use
- require linear or clean merge history by team preference

## 26.2 Required CI Checks

Every PR should run:

- install
- lint
- typecheck
- unit tests
- integration tests
- build all apps/packages
- build control-plane production container
- build worker production container
- database migration validation
- Playwright smoke for UI changes
- secret scan
- dependency review

Recommended additional checks:

- CodeQL
- license policy check
- generated type drift check
- dead link and docs smoke check

## 26.3 Deployment Model

- Vercel preview deploys for UI apps
- staging environment for control plane and worker
- staging Supabase project or isolated staging environment
- production deploy only after green CI and explicit promotion

## 26.4 Release Policy

Mirror the discipline seen in `gb-travio-webhooks`:

- semver only for intentional releases
- build identity separate from release identity
- tag-driven releases
- release workflow re-runs verification before publishing
- release notes generated from merged work

## 26.5 Secrets Policy

- GitHub environments with scoped secrets
- no long-lived broad provider tokens in CI if OIDC alternatives exist
- explicit rotation procedure documented

## 27. Pull Request Delivery Model

Every feature lands as a pull request that is operationally complete.

Each PR must include:

- typed code
- tests
- migration scripts if needed
- docs
- observability
- adversarial validation notes
- rollout notes if behavior changes in production

Each PR description should contain:

- problem
- scope
- non-scope
- schema changes
- user-visible changes
- operational changes
- tests executed
- rollback note

## 28. Proposed Roadmap

The roadmap below is intentionally granular. Each line item is designed as a pull request-sized unit or a small bundle of PRs.

## 28.1 Phase 0: Discovery, Asset Control, and Repo Bootstrap

### PR-000: Program Setup

Scope:

- initialize repo from `next-forge`-style structure
- choose workspace manager and lock it
- set Node version policy
- add root README
- add architecture skeleton docs
- add CI skeleton

Must include:

- `README.md`
- `docs/CICD.md`
- `planning/linear/README.md`
- branch protection checklist

Tests:

- workspace install
- lint
- typecheck
- build sanity

### PR-001: Meta Asset Audit

Scope:

- document WABA ownership
- document phone number ownership
- document template ownership
- document current Charles-integrated systems
- document current flows that depend on Charles

Outputs:

- asset ownership matrix
- migration blockers list
- connector inventory

No code required unless automation helpers are built.

### PR-002: Compatibility Surface Spec

Scope:

- define old Charles-facing interfaces we will emulate
- define translation into new internal contracts
- publish `docs/INTERNAL_API_SPEC.md`

Tests:

- contract examples validated with schemas

## 28.2 Phase 1: Core Data Plane

### PR-003: Database Foundation

Scope:

- create initial SQL schema
- contacts
- conversations
- messages
- send attempts
- webhook envelopes
- audit logs
- config tables

Must include:

- SQL migrations
- generated TS types
- DB test harness

Adversarial validation:

- invalid state transitions rejected
- foreign key and uniqueness constraints verified

### PR-004: Typed Config and Secrets

Scope:

- centralized env parsing
- per-app `env.ts`
- service-only secret boundaries
- config fingerprinting for runtime status pages

Tests:

- invalid config fails fast
- secret leakage not exposed in runtime status

### PR-005: Auth and RBAC

Scope:

- Supabase Auth integration for operators
- base roles
- tenant and brand scoping
- admin-only settings paths

Tests:

- RLS and role checks
- unauthorized realtime joins rejected

## 28.3 Phase 2: Provider Integration

### PR-006: Meta Provider Client

Scope:

- typed Graph API client wrappers
- token injection
- token scope recording
- request/response normalization
- provider error model

Tests:

- unit tests over error normalization
- contract fixtures for message send and template fetch/update calls
- contract fixtures for media and mark-as-read operations

### PR-007: Webhook Ingress

Scope:

- public webhook endpoint
- verification
- raw body retention
- rejection retention
- fast ACK path
- normalized internal event output

The initial webhook ingest path must preserve:

- raw request body
- headers
- provider object path context
- normalized event ID
- provider message/status identifiers

Tests:

- signature/verification paths
- malformed payload rejection
- duplicate delivery behavior
- latency budget check in harness

Adversarial validation:

- replay attempts
- same event delivered many times
- out-of-order delivery status sequences
- malformed interactive reply payloads

### PR-008: Outbox and Queueing

Scope:

- durable outbound queue
- retry policy
- dead-letter handling
- worker lease/locking
- priority lanes
- per-phone-number throughput scheduling
- per-recipient pair-rate scheduling

Tests:

- retry idempotency
- duplicate worker prevention
- poison job handling
- priority starvation prevention
- recipient pair-limit enforcement

### PR-009: Outbound Dispatch

Scope:

- send free-form messages when eligible
- send template messages
- send media references
- send interactive messages
- record provider IDs

Tests:

- payload validation
- send attempt persistence
- retry-safe dispatch

Adversarial validation:

- provider 429 handling
- pair rate limit handling
- token expiration handling
- template schema mismatch handling
- provider accepted-send without subsequent status handling

### PR-010: Status Reconciliation

Scope:

- status webhook normalization
- message lifecycle projection
- operator-visible state updates
- delivery error detail retention

Tests:

- duplicated statuses
- missing intermediate statuses
- late terminal states
- accepted-versus-delivered distinction preserved

## 28.4 Phase 3: Compatibility Layer

### PR-011: Journey Trigger Compatibility Endpoint

Scope:

- implement Charles-like trigger endpoint
- map incoming compatibility payload to internal journey trigger command

Tests:

- schema compatibility fixtures
- auth and audit behavior

### PR-012: Contact Update Compatibility Endpoint

Scope:

- Charles-like contact mutation endpoint
- external ID-driven updates
- source provenance

Tests:

- contact update idempotency
- invalid property rejection

### PR-013: Partner Event Ingest Compatibility

Scope:

- partner-specific webhook shapes where currently required
- normalization to internal event schema

Tests:

- partner payload fixtures
- auth variations

## 28.5 Phase 4: Operator Inbox

### PR-014: Conversation Read APIs

Scope:

- list conversations
- get thread detail
- get contact summary
- search

Tests:

- RLS coverage
- pagination and filtering

### PR-015: Conversation Realtime

Scope:

- Supabase Broadcast topics for conversation updates
- assignment updates
- queue/routing dashboards

Tests:

- private channel authorization
- topic isolation
- cleanup/unsubscribe paths

### PR-016: Message Composer and Send UI

Scope:

- operator composer
- free-form eligibility state
- template picker
- send confirmation and error surfaces

Tests:

- Playwright critical send flow
- disabled-state handling for ineligible sends

### PR-017: Assignment, Notes, and Internal Metadata

Scope:

- assign conversation
- add notes
- set status
- add internal tags

Tests:

- audit log entries for all operator actions

## 28.6 Phase 5: Templates, Contacts, and Audiences

### PR-018: Template Registry Mirror

Scope:

- fetch and store provider templates
- approval status
- locale and variable metadata
- sync job
- button and component metadata

Tests:

- template state drift handling
- local cache refresh correctness

### PR-019: Contact Import and Export

Scope:

- bulk import
- export
- dedupe rules
- provenance tracking

Tests:

- large file validation
- duplicate merge policy

### PR-020: Lists and Segments

Scope:

- static lists
- rule-based segments
- segment snapshots for campaigns

Tests:

- deterministic segment materialization
- query performance checks

## 28.7 Phase 6: Campaigns

### PR-021: Campaign Data Model

Scope:

- campaign config
- target snapshot
- scheduling metadata
- lifecycle states

### PR-022: Campaign Dispatcher

Scope:

- recipient chunking
- throttle control
- pause/resume/cancel
- per-phone-number shaping
- per-recipient pair-rate guardrails
- priority handling against operator and transactional traffic

Tests:

- rate control
- pause/resume safety
- no double-send on retry

### PR-023: Campaign UI

Scope:

- create campaign
- choose audience
- choose template
- review dry-run counts
- launch and monitor

Tests:

- Playwright launch flow
- policy and warning states

## 28.8 Phase 7: Journeys / Automation

### PR-024: Journey Runtime Core

Scope:

- journey definition schema
- versioning
- runtime execution engine
- simple nodes:
  - wait
  - branch
- send template
- send interactive
- update contact
- emit internal event

Tests:

- deterministic execution
- retry-safe node execution
- version pinning for live runs

### PR-025: Event Router

Scope:

- event-to-journey mapping
- dedupe and replay protection
- idempotent trigger semantics

### PR-026: Journey Admin UI

Scope:

- list journeys
- view versions
- publish/unpublish
- inspect run history

Do not build a rich visual editor initially. Use a structured form or JSON-backed admin surface until runtime behavior is stable.

## 28.9 Phase 8: Integrations and Analytics

### PR-027: Integration Credentials and Connector Model

Scope:

- external system credentials
- per-connector config
- inbound mapping config

### PR-028: Event Feed and Replay Tools

Scope:

- browse inbound events
- replay selected events
- inspect webhook envelopes and rejections

This should deliberately resemble the operational clarity of `gb-travio-webhooks`.

### PR-029: Analytics and Runtime Dashboards

Scope:

- campaign reporting
- delivery/failure summaries
- queue depth and backlog
- webhook rejection summaries

## 28.10 Phase 9: Migration and Cutover

### PR-030: Charles Data Migration Tooling

Scope:

- contact import pipeline
- subscriber state import
- template metadata bootstrap
- flow mapping inventory

### PR-031: Dual-Run Harness

Scope:

- compare incumbent-triggered behavior with internal behavior
- shadow event execution where possible
- diff reporting

### PR-032: Cutover Runbook

Scope:

- phased caller switch
- canary tenants or brands
- rollback switches
- operator communications

## 28.11 Phase 10: Hardening and Readiness

### PR-033: Adversarial Review Closure Pass

Scope:

- review replay protections
- verify rate-limit handling
- verify webhook flood handling
- verify tenant isolation
- verify operator audit coverage

Output:

- updated hardening issues in `planning/linear/BACKLOG.yaml` and synced Linear entries

### PR-034: Performance and Capacity Validation

Scope:

- webhook ingest load tests
- dispatch throughput tests
- realtime subscription tests
- campaign fan-out simulation

### PR-035: Documentation Closure

Scope:

- finalize architecture docs
- finalize internal API and webhook docs
- finalize CI/release policy
- finalize published operator docs in `apps/docs`

## 29. Definition Of Done Per PR

No PR is complete unless:

- code is typed
- lint passes
- tests pass
- migrations are validated
- docs are updated
- observability is added
- rollback note exists
- adversarial cases were considered

## 30. Testing Strategy

## 30.1 Unit Tests

For:

- normalization
- schema parsing
- retry policy
- template validation
- rate-limit policy

## 30.2 Integration Tests

For:

- DB writes
- worker locks
- queue transitions
- webhook ingest
- compatibility endpoints

## 30.3 End-To-End Tests

For:

- login
- inbox read
- template send
- campaign create
- journey trigger

## 30.4 Adversarial Tests

Required cases:

- webhook replay
- duplicate send attempt
- pair-rate-limit stress
- template mismatch
- missing webhook ack
- late delivery receipts
- malformed media references
- expired provider credentials
- cross-tenant data access attempts
- WABA/phone-number misbinding
- accepted send with no terminal webhook status
- invalid operator free-form send outside eligibility window

## 31. Migration Strategy

## 31.1 Migration Stages

1. Inventory and export
2. Compatibility shim deployed but unused
3. Shadow ingest and compare
4. Limited inbound event cutover
5. Limited outbound cutover
6. Operator inbox cutover
7. Campaign and automation cutover
8. Charles decommission

## 31.2 Migration Guardrails

- no big-bang cutover without shadow data
- every switch must have rollback
- preserve raw inbound payloads from day one
- preserve message and webhook IDs for cross-system tracing

## 32. Operational Runbooks Required Before Production

- provider token rotation
- webhook outage response
- provider rate-limit response
- queue backlog response
- bad campaign halt procedure
- bad template rollback procedure
- conversation-send incident response
- tenant access incident response

## 33. Implementation Recommendations

## 33.1 Immediate Recommendation

Start with the following concrete sequence:

1. Confirm WABA and phone-number ownership.
2. Stand up the repo and CI/CD scaffolding.
3. Build the DB schema and compatibility endpoints.
4. Build webhook ingress and dispatch.
5. Build the inbox read path.
6. Build template registry and send UI.
7. Only then move into campaign and journey parity.

## 33.2 Immediate Anti-Recommendations

Do not start with:

- a drag-and-drop journey editor
- a fully custom inbox UI
- AI copilot features
- broad connector catalog UI
- a pure-serverless-only control plane

## 34. Open Questions For Stakeholders

These need answers before Phase 1 exits.

1. Do we own the WABA, phone numbers, and templates today?
2. What exact upstream systems currently call Charles APIs or depend on Charles webhooks?
3. Is message history migration required, or only continuity going forward?
4. Which connectors are day-one critical: Shopify, CRM, CDP, Emarsys, custom backend, other?
5. Is the platform single-brand internal, or must it support multiple brands with strict isolation?
6. What are the expected outbound volumes and peak campaign sizes?
7. Do operators need full inbox parity on day one, or is limited support tooling acceptable during cutover?
8. Must current Charles flow semantics be preserved exactly, or can triggers map to newly modeled journeys?

## 35. Final Recommendation

Build this as an internal WhatsApp control plane with a compatibility facade, not as a loose bundle of webhook handlers.

Use:

- `next-forge`-style monorepo structure
- Vercel for the operator UI
- Supabase for database, auth, storage, and realtime
- a dedicated Node control-plane service and worker for provider runtime concerns
- `gb-travio-webhooks`-style repository discipline for CI/CD, documentation, adversarial review, and release flow

That is the shortest path to a system that is operationally credible, migratable, and maintainable.
