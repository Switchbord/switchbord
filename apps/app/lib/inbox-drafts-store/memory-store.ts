import type { InboxDraftsStore } from "./types";

// In-memory fallback for the drafts store. Used in two situations:
//   1. SSR — `globalThis.indexedDB` is undefined, so the create-store
//      factory returns one of these instead of the Dexie impl.
//   2. Tests — fake-indexeddb lives in jsdom and may not be wired
//      up; explicit `new MemoryInboxDraftsStore()` keeps test
//      expectations free of IDB lifecycle concerns.
//
// OPTION A (conversationId-only) means there's no per-scope
// isolation logic here: a single Map holds every draft for the
// current tab. The store is short-lived (one per tab per request
// in SSR, one per test in unit tests), so memory pressure is not a
// concern.
export class MemoryInboxDraftsStore implements InboxDraftsStore {
	private readonly drafts = new Map<string, string>();

	async getDraft(conversationId: string): Promise<string | undefined> {
		return this.drafts.get(conversationId);
	}

	async setDraft(conversationId: string, body: string): Promise<void> {
		this.drafts.set(conversationId, body);
	}

	async clearDraft(conversationId: string): Promise<void> {
		this.drafts.delete(conversationId);
	}

	async listAllDrafts(): Promise<Record<string, string>> {
		const out: Record<string, string> = {};
		for (const [conversationId, body] of this.drafts) {
			out[conversationId] = body;
		}
		return out;
	}
}

export const createMemoryInboxDraftsStore = (): InboxDraftsStore =>
	new MemoryInboxDraftsStore();
