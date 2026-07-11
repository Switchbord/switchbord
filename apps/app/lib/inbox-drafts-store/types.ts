// OPTION A — drafts are scoped solely by `conversationId`. Conversation
// IDs are globally unique UUIDs in the Switchbord data model, and the
// operator/workspace pairing is server-enforced (a conversation that
// exists in workspace A cannot be opened in workspace B by the same
// browser), so a single conversationId is a safe primary key. The
// interface intentionally omits any owner/workspace scope to keep
// blast radius minimal: drafts are a separate concern from the
// inbox-cache DB and never participate in scope transitions.

export interface InboxDraftRecord {
	readonly conversationId: string;
	readonly body: string;
	// ISO 8601 timestamp of the most recent write. Useful for telemetry
	// / future "stale draft" heuristics; the in-memory map and the
	// Dexie table both store it for symmetry.
	readonly updatedAt: string;
}

export interface InboxDraftsStore {
	// Read a single draft by conversationId. Resolves to `undefined`
	// when the conversation has no draft.
	getDraft(conversationId: string): Promise<string | undefined>;
	// Upsert a draft. Writes are best-effort — callers (zustand
	// mutators) catch and swallow errors so a Dexie write failure
	// never throws into React's commit phase.
	setDraft(conversationId: string, body: string): Promise<void>;
	// Delete a single draft. Safe to call when no draft exists.
	clearDraft(conversationId: string): Promise<void>;
	// Bulk read for rehydrate. Returns a plain
	// `{ [conversationId]: body }` map. Missing keys are simply absent
	// from the result.
	listAllDrafts(): Promise<Record<string, string>>;
}
