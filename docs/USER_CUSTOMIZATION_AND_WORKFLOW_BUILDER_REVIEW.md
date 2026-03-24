# User Customization And Workflow Builder Review

Date: 2026-03-24

## Purpose

This note captures two related design questions:

1. how much user-driven data-model customization `gb-fu-charles` should support without requiring developer intervention
2. what kind of graphical workflow builder should back journeys, automations, and future AI-assisted support flows

The comparison inputs are:

- the sibling `gbcrm` repository one directory up
- the current `gb-fu-charles` architecture and schema
- the current ElevenLabs agent-builder surface as a benchmark for intuitive workflow UX

## Current `gb-fu-charles` state

The platform already has some structural flexibility, but not a real customization model yet.

Current facts:

- `contacts.metadata`, `conversations.metadata`, `channels.metadata`, `campaigns.metadata`, `messages.payload`, and `journeys.definition` are JSON-backed escape hatches
- `tags` exist as first-class workspace-scoped records
- `conversations.tags` is still a plain text array, not a normalized relationship
- `journeys.definition` is a JSON blob with no dedicated graphical editor
- the operator surface has list/read pages for journeys, contacts, inbox, templates, campaigns, and settings, but no builder canvas yet

This means the repo can store flexible state, but it does not yet provide a safe, governed way for workspace users to define new structure.

## What `gbcrm` does well

The sibling CRM uses a metadata-driven model instead of a fixed object schema at the UI layer.

High-value patterns:

- **Custom objects and custom fields are first-class settings concepts.**
  Users can create objects and fields through dedicated settings flows instead of asking developers for every schema change.
- **The customization flow is explicit and staged.**
  Field creation is a two-step flow: select field type, then configure icon/name/settings.
- **The metadata layer is broad, not shallow.**
  The repo contains object metadata, field metadata, page layout metadata, permissions hooks, and synchronization/invalidation logic.
- **There is a graph-based data-model overview.**
  The settings UI uses `@xyflow/react` to render object relationships and the schema map.
- **There is also a separate workflow-diagram stack.**
  The workflow builder is not a toy. It has dedicated canvas components, node/edge state, command menus, insertion flows, and test coverage.

Useful reference files in `gbcrm`:

- `packages/twenty-docs/user-guide/data-model/how-tos/create-custom-fields.mdx`
- `packages/twenty-docs/user-guide/data-model/how-tos/create-custom-objects.mdx`
- `packages/twenty-front/src/pages/settings/data-model/new-field/SettingsObjectNewFieldSelect.tsx`
- `packages/twenty-front/src/pages/settings/data-model/new-field/SettingsObjectNewFieldConfigure.tsx`
- `packages/twenty-front/src/modules/settings/data-model/graph-overview/components/SettingsDataModelOverview.tsx`
- `packages/twenty-front/src/modules/workflow/workflow-diagram/components/WorkflowVisualizer.tsx`
- `packages/twenty-front/src/modules/workflow/workflow-diagram/components/WorkflowDiagramCanvasBase.tsx`

## What is portable to `gb-fu-charles`

The following ideas map well:

### 1. Workspace-defined contact attributes

Users should be able to define contact-level custom attributes without engineering intervention.

Good first examples:

- loyalty tier
- store preference
- acquisition source
- preferred language
- account owner
- CRM synchronization markers
- support-only flags such as `high_touch`, `vip`, `refund_risk`

### 2. Workspace-defined tags

Tags already exist, but they should become more governed and more useful:

- default color/tone
- archived vs active
- reserved/system tags vs user tags
- optional automation eligibility

### 3. Dynamic segments

Users will need audience segmentation without engineering support.

Good initial scope:

- simple rule groups over first-class fields and approved custom attributes
- rule preview count
- saved segments
- static snapshots for campaigns

### 4. User-configurable contact and inbox views

Operators should be able to decide:

- which columns appear in contacts
- which tags/attributes show in the inbox side panel
- which queue filters and saved views matter to them

### 5. Graphical journey builder

The repo should eventually move from raw `journeys.definition` JSON to a real canvas editor backed by a typed schema compiler.

The important portability point from `gbcrm` is not the entire workflow engine. It is the use of a dedicated graph module with strict node/edge types and a separate orchestration layer.

## What should *not* be copied from `gbcrm` yet

The sibling CRM is broader than this platform needs.

Do not copy these patterns directly into `gb-fu-charles` at `0.x`:

- full custom object creation across the whole product
- generalized workspace metadata for arbitrary object types
- a broad page-layout engine
- field-level permissions on a CRM-wide metadata model
- schema invalidation complexity across every screen

That path would turn a WhatsApp control plane into a second CRM before the control plane itself is real.

## Adversarial review

If we implement the wrong kind of customization here, the risks are structural.

### Risk 1: uncontrolled schema drift

If custom fields are only arbitrary JSON keys in `metadata`, then:

- filtering becomes inconsistent
- indexing becomes weak
- exports become unstable
- integration mappings become brittle
- journey conditions become hard to validate

### Risk 2: messaging runtime coupled to user-defined structure

If provider sends, service-window logic, or webhook normalization depend on user-defined fields directly, the core message plane becomes fragile.

The safe rule is:

- provider/runtime invariants stay fixed
- user customization lives above that layer in audienceing, operator views, and journey conditions

### Risk 3: generic-builder inflation

If we build a generic no-code platform too early, we will spend time on:

- node catalogs
- validation DSLs
- migrations between flow versions
- tool sandboxes
- permission matrices
- debugging UX

before the real operational slices are stable.

### Risk 4: false flexibility

If users can add arbitrary fields but cannot:

- filter on them
- export them
- use them in segments
- use them in journeys
- see them in the inbox

then the customization feature is mostly decorative.

## Recommendation

Adopt the `gbcrm` pattern selectively.

### Adopt first

1. **Workspace-defined contact attributes**
2. **Normalized tag model across contacts and conversations**
3. **Saved segments built on fixed plus custom attributes**
4. **Configurable views/columns for contacts and inbox**
5. **A typed graphical journey builder**

### Defer

1. custom objects
2. broad page-layout metadata
3. general-purpose workflow automation outside messaging
4. CRM-scale metadata invalidation complexity

## Proposed data-model direction for customization

Do not use freeform JSON alone.

Instead introduce:

- `custom_attribute_definitions`
- `contact_custom_attribute_values`
- `segment_definitions`
- `segment_snapshots`
- `conversation_tag_links`
- `view_definitions` for inbox/contact table configuration

Suggested shape:

- definitions hold label, key, type, validation rules, allowed options, default visibility, archived state
- values hold typed data or normalized JSON constrained by definition type
- segment definitions hold a typed filter AST, not raw SQL
- journey definitions reference attributes and segments by stable ids/keys

This gives users flexibility without letting arbitrary metadata leak into every critical path.

## ElevenLabs builder benchmark

The current ElevenLabs agent-builder benchmark is useful because it combines three things cleanly:

1. template-first starting points
2. a graphical workflow canvas
3. auxiliary capability catalogs such as tools and knowledge bases

The important UX ideas to borrow are:

### 1. Template-first entry

Users should not start from a blank canvas every time.

Examples for this repo:

- abandoned cart recovery
- FAQ deflection
- order tracking
- return and exchange flow
- appointment reminder
- subscriber opt-in collection
- special occasion message flow

### 2. Split view: catalog plus canvas

The screenshot pattern is strong:

- left rail for templates and capability selection
- main canvas for the active flow
- action buttons for use-template, preview, details

That is a better starting point than dropping users into a raw graph editor.

### 3. Knowledge base as a first-class asset

For `gb-fu-charles`, this should become a future feature for:

- FAQ answers
- policy documents
- shipping and return rules
- store/location guides
- product feed-derived facts

But this should remain separate from the core journey graph. The graph should reference a knowledge asset, not embed retrieval logic everywhere.

### 4. Tool catalog as a first-class asset

This maps well to our platform if treated as a controlled action catalog.

Examples:

- lookup order status
- fetch CRM profile
- create support ticket
- update contact attribute
- add or remove tag
- enqueue template send
- invoke outbound webhook

### 5. Preview and testing loop

This is essential.

A journey builder should support:

- sample contact payload preview
- variable preview
- dry-run branch simulation
- validation errors before publish
- test send in a staging workspace

## What not to copy from ElevenLabs directly

Some ElevenLabs ideas are not a near-term fit:

- voice-specific turn-taking controls
- agent transfer semantics as a primary model
- full conversational AI stack as the center of the product
- broad tool execution for arbitrary enterprise actions before core messaging flows are safe

This platform should stay messaging-first, not become a general agent platform by accident.

## Can the existing `gbcrm` graphics module be adapted?

Yes, in principle. The practical answer is:

- **the exact module should not be copied wholesale**
- **the same technical family is a good choice**

Why:

- `gbcrm` already uses `@xyflow/react`
- it already has organizational patterns for graph state, node/edge typing, and insertion flows
- that reduces selection risk for this repo

What should be adapted conceptually:

- typed node definitions
- typed edge definitions
- dedicated canvas module
- insertion flow for adding nodes
- separate inspector/config panels
- read-only preview mode and editable mode

What should be rebuilt for this repo:

- node taxonomy around WhatsApp/journey semantics
- validation rules around provider and service-window constraints
- segment/contact-attribute references
- publish/test lifecycle

## Recommended staged adoption sequence

1. Introduce workspace-defined contact attributes and normalized conversation/contact tags.
2. Add segment definitions with preview counts and campaign snapshot support.
3. Add configurable inbox/contact views using those fields and tags.
4. Introduce a typed journey schema compiler before adding any canvas UI.
5. Add an `@xyflow/react`-based journey canvas with a very small node catalog:
   - trigger
   - condition
   - wait
   - send template
   - update attribute
   - add/remove tag
   - outbound webhook
6. Add templates and starter flows before broad freeform building.
7. Add preview/test harness and publish/version semantics.
8. Add knowledge assets and tool catalog only after the message-plane runtime is durable.

## Minimum first implementation

If the goal is maximum leverage without blowing up scope, the first slice should be:

- custom contact attributes
- normalized tags
- saved segments
- configurable contact/inbox side-panel fields
- journey schema typed in code, still edited as structured forms

Only after that should the graphical builder ship.

That order preserves the most important principle:

the workflow builder should sit on top of a stable, user-configurable data model, not invent one implicitly through node configuration.
