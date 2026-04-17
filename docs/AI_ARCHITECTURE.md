# Switchbord AI Architecture — Implementation Plan

## 1. AI Assistant (PostHog MaxAI equivalent)

### Component architecture

```
apps/app/
  components/
    ai-assistant.tsx           # Sliding panel container (w-[512px], right, z-50)
    ai-assistant/
      assistant-chat.tsx       # useChat wrapper, message rendering
      assistant-thread.tsx     # Message thread (scroll container)
      assistant-input.tsx      # Auto-resize textarea + submit/stop
      assistant-tool-call.tsx  # Inline tool call progress/result card
      assistant-context.tsx    # Page context badge display
      suggestion-pills.tsx     # Welcome screen suggestion chips
  app/api/ai-assistant/
    route.ts                   # POST /api/ai-assistant — streamText handler
```

### API route pattern (Vercel AI SDK)

```typescript
// apps/app/api/ai-assistant/route.ts
import { convertToModelMessages, streamText } from 'ai';
import { anthropic } from '@ai-sdk/anthropic';
import { openai } from '@ai-sdk/openai';

export async function POST(req: Request) {
  const { messages, context, provider, model } = await req.json();

  // Resolve model from workspace's configured provider
  const llm = resolveModel(provider, model); // anthropic('claude-sonnet-4-5')

  const result = streamText({
    model: llm,
    system: buildSystemPrompt(context),
    messages: await convertToModelMessages(messages),
    tools: {
      searchConversations: { /* ... */ },
      getContactDetails: { /* ... */ },
      generateTemplateSuggestion: { /* ... */ },
      draftMessage: { /* ... */ },
      openSetupGuide: { /* ... */ },
    },
  });

  return result.toUIMessageStreamResponse();
}
```

### Tools the assistant should have

| Tool | Description | Data source |
|---|---|---|
| `searchConversations` | Find conversations by contact name, topic, status | conversations table |
| `getContactDetails` | Look up a contact and their history | contacts + conversations |
| `generateTemplateSuggestion` | Draft a WhatsApp template given topic/CTA | template schema + LLM |
| `draftMessage` | Suggest a reply given conversation context | messages table |
| `getUsageStats` | Show workspace usage/spend | llm_provider_configs |
| `openSetupGuide` | Walk user through setup steps | onboarding checklist |
| `explainFeature` | Explain how Switchbord features work | documentation |

### Page context injection

Sent with every request via `body` in useChat:
- `pageType`: 'inbox' | 'conversation' | 'contact' | 'settings' | 'setup'
- `entityId`: current entity being viewed
- `entityData`: summary fields for context window (name, status, last message)

## 2. Agent Builder (ElevenLabs-inspired)

### Agent config schema (already in DB as `ai_agents` table)

```typescript
type AgentConfig = {
  name: string;
  description?: string;
  provider: 'openai' | 'anthropic' | 'openrouter';
  model: string;
  systemPrompt: string;
  firstMessage?: string;
  temperature: number;     // 0-2, default 0.7
  maxTokens: number;       // default 1024
  tools: AgentTool[];      // JSONB array
  mcpServers: MCPServer[]; // JSONB array
  useCase: 'assistant' | 'customer_response' | 'workflow' | 'campaign' | 'support';
  isActive: boolean;
};

type AgentTool = {
  type: 'webhook' | 'function' | 'mcp';
  name: string;
  description: string;
  // webhook: { url: string; method: 'POST'; headers: Record<string, string> }
  // function: { handler: string; parameters: JSONSchema }
  // mcp: { serverUrl: string; apiKey?: string; toolsFilter?: string[] }
};

type MCPServer = {
  name: string;
  url: string;
  apiKey?: string;
  toolsFilter?: string[];  // only expose these tools
};
```

### Agent builder UI (future)

A page at /agents or /settings/agents:
- List of agents with name, use case badge, active toggle
- Agent editor with: name, description, system prompt editor (textarea), model selector, temperature slider, max_tokens number input
- Tools configuration: add/remove webhook tools, function tools, MCP server connections
- "Test agent" button that opens a mini chat with the agent configuration

## 3. LLM Provider Management

### Credential flow

1. User saves API key via Settings → AI Providers → Connect button
2. Key saved to Supabase Vault via `updateWorkspaceSecrets()`
3. Key fetched at runtime via `readWorkspaceSecret()` by the worker or API route
4. Model instantiated using Vercel AI SDK provider packages:
   - `import { anthropic } from '@ai-sdk/anthropic'` with ANTHROPIC_API_KEY env
   - `import { openai } from '@ai-sdk/openai'` with OPENAI_API_KEY env
   - OpenRouter uses OpenAI-compatible API: `createOpenAI({ baseURL: 'https://openrouter.ai/api/v1', apiKey: key })`

### Model resolution

```typescript
function resolveModel(provider: string, modelId: string) {
  const apiKey = readWorkspaceSecret(workspaceId, `${provider}-api-key`);
  switch (provider) {
    case 'anthropic': return anthropic(modelId, { apiKey });
    case 'openai': return openai(modelId, { apiKey });
    case 'openrouter':
      return createOpenAI({ baseURL: 'https://openrouter.ai/api/v1', apiKey })(modelId);
  }
}
```

## 4. DB Schema (migration 20260414000000)

- `llm_provider_configs`: workspace_id, provider, is_enabled, workflow_model, conversation_model, usage stats
- `ai_agents`: full agent config (name, model, system_prompt, tools jsonb, mcp_servers jsonb, use_case)
- `ai_threads`: user threads with context metadata
- `ai_thread_messages`: messages with token usage tracking
- `workspace_secret_bindings`: extended for openai/anthropic/openrouter API keys

## 5. Package Structure

### New packages to create

- `packages/ai/` — LLM provider abstraction: resolveModel(), buildSystemPrompt(), agent execution
  - `providers.ts` — anthropic/openai/openrouter instantiation
  - `prompts.ts` — system prompt builders for different use cases
  - `agents.ts` — load agent config, build agent with tools
  - `tools.ts` — tool definition registry (searchContacts, generateTemplate, etc.)
  - `keys.ts` — env var schema (@t3-oss)

### Dependencies to add

```json
{
  "dependencies": {
    "ai": "^5.0.0",
    "@ai-sdk/anthropic": "^2.0.0",
    "@ai-sdk/openai": "^2.0.0",
    "@ai-sdk/react": "^2.0.0"
  }
}
```

## 6. Implementation Phases

### Phase 1 ✅ — LLM Provider Settings (this PR)
- DB migration for llm_providers, ai_agents, ai_threads
- Settings → AI Providers tab with per-provider credential save
- Model selection dropdowns for workflow vs conversation use cases

### Phase 2 — AI Assistant Sidebar (next sprint)
- `packages/ai/` with provider abstraction + prompt builders
- `/api/ai-assistant` route with streamText + tools
- `ai-assistant.tsx` sliding panel (512px, right, PostHog MaxAI pattern)
- `useChat` with context injection from current page
- Tool definitions: searchConversations, getContactDetails, draftMessage

### Phase 3 — Agent Builder UI (2-3 sprints out)
- /settings/agents or /agents page
- Agent CRUD: name, description, system prompt, model, tools, MCP servers
- Agent test chat (mini chat interface with the agent config)
- Agent-to-agent handoff tools

### Phase 4 — Agent Execution in Worker (3-4 sprints) ✅ Auto-Trigger Agent shipped

- Worker job type: `agent.run` — load agent config, instantiate model, execute conversation
- Customer conversation agents: run on incoming WhatsApp messages
- Template generation agents: auto-draft templates from topic
- Campaign agents: generate personalized messages per segment

**Shipped (BORD-192):** Auto-trigger agent execution on inbound WhatsApp messages. When an inbound message arrives and the conversation's assigned agent has `auto_trigger = true`, the worker enqueues an `agent.run` outbox job. The agent runs with the full conversation history as context and produces a draft message. Drafts are held for operator review — they are not dispatched automatically. This fulfils the "human-in-the-loop" requirement for production AI agents.

### Phase 5 — Agent Orchestration (4-5 sprints)
- Multi-agent pipelines: agent A handles qualification → handoff to agent B for response
- MCP server connections: CRM tools, database queries, external APIs
- Agent evaluation: track agent quality, A/B test models

## 7. Linear Issues to Create

| # | Title | Priority | Phase |
|---|---|---|---|
| BORD-121 | feat: AI assistant sidebar — streaming chat with page context | High | 2 |
| BORD-122 | feat: LLM provider abstraction package (@repo/ai) | High | 2 |
| BORD-123 | feat: AI assistant tools — searchConversations, getContactDetails, draftMessage | High | 2 |
| BORD-124 | feat: Agent builder UI — CRUD for AI agents with system prompt editor | Medium | 3 |
| BORD-125 | feat: Agent tools + MCP server configuration in agent builder | Medium | 3 |
| BORD-126 | feat: Agent test chat — mini chat interface for testing agent configs | Medium | 3 |
| BORD-127 | feat: Worker agent execution — run AI agents on incoming WhatsApp messages | High | 4 |
| BORD-128 | feat: Agent-to-agent handoff and multi-agent pipelines | Medium | 5 |
| BORD-129 | feat: Agent evaluation — track quality, A/B test models, monitor token spend | Medium | 5 |
| BORD-130 | docs: AI assistant architecture and user-facing documentation | Medium | 2 |

## 8. Draft Accept/Reject API

Agent-generated messages are persisted as drafts and must be explicitly accepted or rejected by an operator before dispatch.

### Endpoints

```
POST /api/conversations/:conversationId/drafts/:draftId/accept
POST /api/conversations/:conversationId/drafts/:draftId/reject
```

### Accept flow

1. Operator clicks "Accept" on the draft banner in the inbox.
2. `POST /accept` updates the draft status to `accepted`, creates an `outbox_jobs` row of type `send_message` with the draft body, and logs the action in `audit_logs`.
3. The worker picks up the send job and dispatches the message via the Meta API.

### Reject flow

1. Operator clicks "Reject" (optionally with a reason).
2. `POST /reject` updates the draft status to `rejected` and logs the rejection. No outbox job is created.
3. The conversation returns to the normal operator-handled state.

### Request body (reject only)

```json
{
  "reason": "Incorrect tone — too informal for this customer"
}
```

### Response

```json
{
  "draftId": "uuid",
  "status": "accepted" | "rejected",
  "conversationId": "uuid",
  "outboxJobId": "uuid | null"
}
```

## 9. Zustand Draft Persistence

Draft messages (both human-composed and agent-generated) are persisted client-side using Zustand with its `persist` middleware, ensuring drafts survive page navigation and browser refreshes.

### Store location

```
apps/app/store/draft-store.ts
```

### Implementation

```typescript
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface Draft {
  conversationId: string;
  body: string;
  updatedAt: number;
}

interface DraftStore {
  drafts: Record<string, Draft>; // keyed by conversationId
  setDraft: (conversationId: string, body: string) => void;
  clearDraft: (conversationId: string) => void;
  getDraft: (conversationId: string) => string | undefined;
}

export const useDraftStore = create<DraftStore>()(
  persist(
    (set, get) => ({
      drafts: {},
      setDraft: (conversationId, body) =>
        set((state) => ({
          drafts: {
            ...state.drafts,
            [conversationId]: { conversationId, body, updatedAt: Date.now() },
          },
        })),
      clearDraft: (conversationId) =>
        set((state) => {
          const { [conversationId]: _, ...rest } = state.drafts;
          return { drafts: rest };
        }),
      getDraft: (conversationId) => get().drafts[conversationId]?.body,
    }),
    { name: 'switchbord-drafts' }
  )
);
```

### Inbox draft banner

When a draft exists for the active conversation, a banner is rendered above the composer showing:

- **Agent drafts:** "AI suggested a reply" with Accept / Reject buttons (wired to the draft accept/reject API).
- **Human drafts:** Auto-saved body text restored from Zustand persisted state. Cleared on successful send.
