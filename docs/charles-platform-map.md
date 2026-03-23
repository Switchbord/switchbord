# Charles Platform Map

## Scope

This document is a reverse-mapped view of Charles based on the Charles help center surfaced through Context7, plus engineering inference about how to integrate with Charles as a WhatsApp operating layer.

This is not a codebase map of the local implementation. It remains a reverse map of Charles itself, used to drive parity decisions and migration planning inside this repository.

## Evidence Base

Primary source used:

- Context7 library: `/websites/help_hello-charles_en`

Relevant surfaced docs:

- `API document: journey trigger`
- `How to set up an Emarsys automation`
- `Emarsys birthday campaign`
- `Integrate charles with Emarsys`
- `Segments, lists, collecting birthdays`
- `Conversations` collection

## Executive Summary

Charles appears to be a WhatsApp-first customer engagement platform for commerce brands. It is not just a send-message API. The product shape implied by the docs is:

- customer identity and subscription state
- segmentation and audience management
- event-driven journeys and flows
- outbound campaign execution
- operator-facing conversations and support/sales inbox
- WhatsApp template and policy handling
- integrations with upstream commerce, CRM, and marketing systems

The most useful framing is:

- Charles is the WhatsApp control plane and operator workspace
- upstream systems provide business events and customer data
- WhatsApp is the downstream delivery channel with Meta-imposed rules

If you integrate with Charles lightly, Charles owns most of the WhatsApp-specific complexity. If you go beyond that boundary, you are building a messaging platform, not a wrapper.

## Product Model

### 1. Contacts, Audiences, and Subscribers

The docs imply a customer identity layer centered on contacts and subscriber state.

Observed concepts:

- `contact`
- `external_reference_id`
- `phone`
- `email`
- `person_properties`
- lists
- segments
- audience builder
- subscriber status

Likely role:

- store the customer identity Charles uses to target and personalize WhatsApp communication
- track whether a person is addressable on WhatsApp
- expose segmentable profile data for campaigns and journeys

Engineering inference:

- `external_reference_id` is the join key between Charles and external systems
- phone and email can both participate in identity resolution
- profile data is mutable and supports lifecycle use cases like birthday campaigns

### 2. Journeys and Flows

Journeys are the automation engine.

Direct evidence:

- flows can be triggered via a REST endpoint
- flows can also be triggered by partner-originated webhooks such as Emarsys custom events
- request bodies can include a phone number plus arbitrary personalization data

Likely role:

- orchestrate lifecycle and event-driven messaging
- map business events to WhatsApp communication sequences
- personalize content from event payloads and contact fields

Typical use cases suggested by the docs:

- abandoned cart
- birthday automation
- CRM-triggered outreach
- other commerce lifecycle messaging

### 3. Conversations and Feed

Conversations appear to be the human or hybrid operating surface.

Direct evidence from the collection summary:

- conversation screen
- different conversation types
- chat templates
- triggering flows directly from the feed
- carts inside the conversation interface
- editing contact details
- WhatsApp 24-hour service window
- message template handling and rejection concerns

Likely role:

- support and sales inbox
- bridge between automated journeys and human handling
- operator surface for responding within WhatsApp policy constraints

Important implication:

- Charles is not only for outbound automation
- Charles also appears to cover active customer conversations and operator workflows

### 4. Templates and Meta Boundary

The docs explicitly reference:

- WhatsApp message templates
- the 24-hour service window
- template rejections by Meta

This strongly implies Charles abstracts the WhatsApp Business Platform, but does not remove Meta policy from the system design.

Practical consequence:

- freeform service-style messaging is constrained by conversation state
- proactive outbound requires approved templates
- Charles likely surfaces these constraints in UI and workflow configuration

### 5. Campaigns and Broadcasts

The surfaced snippets do not expose a direct campaign API, but the product description and integration use cases suggest a campaign or broadcast capability.

Likely role:

- send segmented outbound WhatsApp messages at scale
- reuse the same contact, template, and policy substrate used by journeys
- give marketers a non-transactional outbound surface distinct from event-driven flows

### 6. Integrations

Integrations are central to the product, not a side feature.

Direct evidence:

- Charles can receive external custom events from Emarsys
- Charles can import contact lists and segments from Emarsys
- Charles can act as a WhatsApp channel inside external automations
- WhatsApp subscriber information can participate in upstream segmentation

Likely role:

- ingest customer and event data from commerce/CRM/CDP tools
- send WhatsApp actions based on upstream events
- feed channel and subscriber state back into the business stack

### 7. AI Agents

The Context7 library entry describes Charles as supporting AI agents for sales and support. The surfaced docs in this pass did not provide detailed AI subsystem behavior.

Conservative inference:

- AI is likely layered onto conversations and support/sales workflows
- probable uses are FAQ response, triage, handoff support, and guided selling

Unknowns:

- exact configuration model
- agent boundaries vs human inbox usage
- escalation logic
- reporting and audit controls

## Operating Model

A likely end-to-end operating loop for a business using Charles:

1. A contact is created or synced into Charles.
2. The contact becomes a WhatsApp subscriber or already has a WhatsApp-reachable identity.
3. External systems send business events into Charles, or internal teams define campaign and journey logic in Charles.
4. Charles resolves the target contact and personalization data.
5. Charles sends messages using the appropriate WhatsApp mode:
   - template-based outbound when proactive
   - service-window messaging when the conversation is open
6. If the customer replies or needs assistance, the interaction moves into Conversations for operator or AI handling.
7. Subscriber state, segmentation state, and conversation activity feed future campaigns and automations.

That pattern positions Charles as the middle layer between:

- upstream systems of record
- downstream WhatsApp delivery
- operator-facing support/sales activity

## Application Shape

Based on the docs, the app shape probably looks like this:

### Admin and Operator Surfaces

- audience builder
- contact profile management
- journey builder
- conversations/feed
- template-related configuration
- integration settings
- API key management

### Integration Surfaces

- inbound event ingestion endpoints
- outbound journey trigger endpoint
- contact mutation endpoint
- API keys and shared secrets

### Core Domain Areas

- identity and subscriber state
- event ingestion
- message orchestration
- policy-aware delivery
- conversation management
- operator tooling

## API Surfaces

Only a few concrete API surfaces were directly exposed in the surfaced docs. Those are enough to infer the boundary model.

### 1. Journey Trigger API

Observed endpoint pattern:

```text
POST https://journeys.hello-charles.com/webhooks/v0/rest-trigger/organization/{ORG_ID}/flow/{FLOW_ID}/trigger/{TRIGGER_ID}
```

Auth:

- `X-Api-Key`

Payload shape:

- `phone_number`
- arbitrary additional key/value pairs for personalization

What this tells us:

- journeys are externally triggerable
- flow execution is scoped to organization and flow identifiers
- Charles accepts custom business payloads for message personalization

Example conceptual payload:

```json
{
  "phone_number": "491234567890",
  "first_name": "Max",
  "discount_code": "happybday24"
}
```

### 2. Incoming Custom Event Webhook

Observed endpoint pattern:

```text
POST https://<instance>.hello-charles.com/api/v0/webhooks/incoming/emarsys/custom_external_event
```

Auth:

- JWT authentication with a shared secret configured in Charles

Payload concepts:

- `event_name`
- `event_data`
- `contact_data.external_reference_id`
- `contact_data.email`
- `contact_data.phone`

What this tells us:

- Charles supports partner-specific inbound event ingestion
- event payloads are designed to drive journeys and personalization
- contact resolution can happen from multiple identity fields

Example conceptual payload:

```json
{
  "event_name": "abandoned_cart",
  "event_data": {
    "cartData": [
      {
        "item": "SKU-123",
        "name": "Running Shoe",
        "price": 100,
        "quantity": 1
      }
    ]
  },
  "contact_data": {
    "external_reference_id": "user123",
    "email": "test@example.com",
    "phone": "+491234567890"
  }
}
```

### 3. Contact Update API

Observed endpoint pattern:

```text
PUT https://{charles_universe_domain}/api/v1beta/contact/
```

Payload concepts:

- `external_reference_id`
- `source_type`
- `person_properties`

Documented example property:

- `date_of_birth`

What this tells us:

- contact profile mutation is exposed as an API
- external systems are expected to keep Charles profile data current
- Charles likely uses contact properties for segmentation and journey personalization

Example conceptual payload:

```json
{
  "external_reference_id": "admin@hello-charles.com",
  "source_type": "website",
  "person_properties": {
    "date_of_birth": "18.10.1993"
  }
}
```

## Boundary Model

The surfaced APIs suggest three clear boundary classes:

### A. Inbound Business Events

External tools tell Charles that something business-relevant happened.

Examples:

- birthday reached
- abandoned cart
- contact entered segment
- CRM state changed

Charles responsibility:

- resolve target identity
- ingest event payload
- start the configured automation or make the event available to journey logic

### B. Outbound Orchestration Entry Points

External systems can explicitly tell Charles to start a flow for a person.

Charles responsibility:

- execute flow logic
- personalize messages
- apply WhatsApp policy constraints
- manage the operator/runtime side of the journey

### C. Profile Synchronization

External systems update durable customer attributes in Charles.

Charles responsibility:

- maintain targeting and personalization state
- use updated properties in segmentation, journeys, or operator context

## Inferred Internal Architecture

This section is inference, not direct evidence.

If Charles were implemented coherently from the docs, its major subsystems would likely be:

- contact/profile service
- audience and segmentation engine
- journey builder and execution engine
- template registry or template integration layer
- channel delivery adapter for WhatsApp
- conversation/inbox service
- integration adapter layer
- API key and secret management
- operator/admin UI

## Business Logic

### Identity and Reachability

- contacts must be addressable by WhatsApp-compatible identity
- external reference IDs likely stabilize joins with upstream systems
- subscriber status determines whether marketing use cases are allowed

### Message Eligibility

- freeform messaging appears constrained by the WhatsApp service window
- proactive sends require approved templates
- some sends will fail or be blocked due to Meta policy, not only application logic

### Automation

- journeys are event-driven and data-driven
- payload fields become personalization inputs
- the same contact substrate likely supports campaigns and journeys

### Human Escalation

- conversations/feed likely becomes the fallback or active workspace when automation is insufficient
- chat templates appear to support faster operator response

### Commerce Awareness

- carts and possibly product/order context appear inside payloads and the conversations UI
- the platform is likely optimized for ecommerce CRM use cases rather than generic messaging

## Wrapper vs Intensive Engineering

The key architectural question is whether you want Charles to remain the WhatsApp control plane.

### Light Wrapper

In a light wrapper model, your application does the minimum necessary around Charles:

- sync contacts and selected profile properties
- translate business events into Charles flow triggers
- receive a small set of inbound events or statuses
- store audit records and correlation identifiers
- expose a narrow internal API for the rest of your product

Typical components:

- one outbound Charles client
- one inbound webhook receiver
- a small database for dedupe, audit, and message status snapshots
- config mapping internal events to Charles flows and templates

What stays inside Charles or Meta:

- template lifecycle
- conversation window enforcement
- most inbox and operator workflows
- much of the send-policy complexity
- much of the operational messaging model

This is still a wrapper if your system mostly tells Charles what happened and Charles handles WhatsApp execution.

### Intensive Engineering

You cross into intensive engineering when your product starts owning WhatsApp as infrastructure.

That includes building your own:

- direct WhatsApp send pipeline
- template registry and approval sync
- conversation-window eligibility logic
- durable event ingestion and replay system
- reconciliation for delivery states
- throughput scheduler
- shared inbox or agent routing model
- multi-tenant provider configuration
- analytics and operational tooling

At that point, Charles is no longer the control plane. You are building a messaging platform.

### Practical Rule

It is still a wrapper if you stop at:

- outbound trigger calls
- contact sync
- webhook verification and normalization
- idempotency and retries
- minimal persistence
- observability and replay for failed requests

It becomes a platform effort when you own three or more of:

- direct provider integration
- template lifecycle management
- session-window logic
- canonical message ledger and reconciliation
- traffic shaping and rate control
- inbox and operator experience
- tenant-level credential and channel management

## Engineering Review by Concern

### Inbound Webhooks

Light wrapper:

- verify auth
- persist raw payloads
- normalize a small event set
- dedupe by message or event ID

Intensive engineering:

- durable event pipeline
- replay and dead-letter handling
- eventual-consistency reconciliation
- full provider event taxonomy normalization

### Template Management

Light wrapper:

- refer to Charles-managed template identifiers
- validate variable presence before trigger/send

Intensive engineering:

- full template registry
- locale/version management
- approval-state sync
- fallback and rollout safety

### Conversation Windows

Light wrapper:

- rely on Charles behavior and guardrails

Intensive engineering:

- own the send-eligibility engine
- choose fallback templates
- resolve late or missing conversation-state signals

### Delivery States

Light wrapper:

- track a compact business-facing state machine
- store correlation IDs and timestamps

Intensive engineering:

- maintain a canonical message ledger
- reconcile partial, late, duplicate, or missing provider statuses
- explain operator-visible delivery ambiguity

### Throughput and Rate Control

Light wrapper:

- queue requests to Charles
- use backoff and circuit breaking

Intensive engineering:

- quality-aware pacing
- tenant fairness
- campaign throttling
- retry budgets
- backpressure management

### Multi-Tenant Support

Light wrapper:

- per-tenant Charles credentials
- per-tenant flow and template mapping

Intensive engineering:

- channel-account provisioning
- credential rotation lifecycle
- tenant isolation guarantees
- onboarding automation

## Recommended Starting Point

If the goal is to use Charles productively without rebuilding WhatsApp infrastructure:

1. Keep Charles as the system of engagement.
2. Build a thin integration service around Charles APIs and webhook boundaries.
3. Persist only:
   - contact references
   - outbound intents
   - webhook events
   - delivery snapshots
   - idempotency keys
4. Make all business actions traceable to Charles flow IDs, trigger IDs, and message identifiers.
5. Do not reimplement template governance, session-window logic, or inbox workflows unless product requirements force it.

## Unknowns and Gaps

The following were not established directly from the surfaced docs:

- exact schema for contacts, subscribers, segments, and lists
- whether campaigns and journeys share a runtime engine
- exact AI agent configuration model
- whether template lifecycle is fully API-addressable or mostly UI-driven
- detailed reporting and analytics surfaces
- exact operator permission model
- exact multi-tenant and workspace model
- whether carts/orders/catalog are native modules or integration enrichments
- exact webhook surfaces beyond the examples observed

## What To Build First

If you want a sane first implementation around Charles, build these in order:

1. Charles API client for journey triggers and contact updates
2. Webhook receiver with auth verification, logging, and dedupe
3. Event-to-flow mapping layer
4. Minimal persistence for auditability and retries
5. Observability around success, failure, and latency

Do not start with:

- direct Meta integration
- your own template CMS
- your own inbox
- your own conversation-window engine

Those are second-system moves unless Charles is proven insufficient.

## Local Analysis Result

Local repository inspection found:

- no files
- no git repository metadata
- no application source
- no schema or migration files
- no existing Charles integration to map

So this document is the platform map currently available in this workspace.
