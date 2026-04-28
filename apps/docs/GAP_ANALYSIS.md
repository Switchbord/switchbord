# Gap Analysis Report - Documentation Coverage (April 2026 Audit)

This report identifies gaps in the current documentation (`apps/docs`) compared to features added since April 10, 2026.

## Major Feature Gaps

| Feature | Status | Coverage Gap |
| --- | --- | --- |
| **Margaret AI Assistant** | Partial | Needs update for CRM tools, knowledge base search (BORD-321), and ElevenLabs KB sync (BORD-322/853ba81). |
| **Visual Template Builder** | Missing | No dedicated page for the 3-pane visual builder (BORD-311/313/315/316) and pixel-accurate renderer. |
| **Graphical Journey Editor** | Missing | No documentation for the React Flow-based journey editor (BORD-317). |
| **Broadcast Engine** | Missing | No documentation for campaign scheduling, audience preview, and fan-out engine (BORD-85, BORD-190, BORD-206). |
| **Marketing Messages API** | Partial | `whatsapp/marketing-messages-api.mdx` exists but needs verification against latest TTL and webhook features (BORD-352-373). |
| **Multi-tenancy & Workspace Scoping** | Missing | Needs a dedicated guide on workspace management, switching, and member invites (BORD-191/275/276). |
| **Consent Ledger** | Partial | Mentioned in roadmap but needs dedicated "Consent & Opt-in" documentation (BORD-193/61). |
| **Inbox & CRM Polish** | Partial | `features/contact-avatars.mdx` exists. Needs docs for attachment sending (BORD-305/342/344), and advanced search (BORD-116). |
| **Public REST API v1** | Partial | `api-reference/introduction.mdx` exists. OpenAPI spec is generated, but needs high-level "getting started with the API" guide. |

## Action Plan

### Batch 1: Core AI (Margaret) & Knowledge Base
- [ ] Update `features/margaret.mdx` with CRM tool details and KB search.
- [ ] Add `features/knowledge-base.mdx` detailing ElevenLabs sync and manual entry management.

### Batch 2: WhatsApp Specifics (Templates, Journeys, MM-API)
- [x] Create `whatsapp/visual-builder.mdx`.
- [x] Create `whatsapp/journey-editor.mdx`.
- [x] Update `whatsapp/marketing-messages-api.mdx`.

### Batch 3: Operations (Broadcasts, Inbox, CRM, Auth)
- [x] Create `operations/broadcasts.mdx`.
- [x] Create `features/inbox-advanced.mdx` (Media, Attachments, Search).
- [x] Add `security/workspace-management.mdx`.

### Batch 4: API & Technical
- [ ] Update `api-reference/introduction.mdx` with V1 specifics.
- [ ] Verify `security/vault-architecture.mdx` against current Supabase RPC implementation.
