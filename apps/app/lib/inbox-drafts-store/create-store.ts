import { createMemoryInboxDraftsStore } from "./memory-store";
import type { InboxDraftsStore } from "./types";

export const isIndexedDBAvailable = () =>
	typeof globalThis !== "undefined" &&
	"indexedDB" in globalThis &&
	globalThis.indexedDB !== undefined &&
	globalThis.indexedDB !== null;

// SSR-safe: `globalThis.indexedDB` is undefined on the server, so
// the factory falls back to the in-memory implementation there.
// Production browser traffic uses the lazy Dexie variant.
const createDefaultInboxDraftsStore = (): InboxDraftsStore => {
	if (!isIndexedDBAvailable()) {
		return createMemoryInboxDraftsStore();
	}
	return createLazyDexieInboxDraftsStore();
};

// Module-level singleton. One store per tab, lazily created on
// first access. Every production caller (currently just the zustand
// persist adapter inside inbox-store.ts) goes through
// `getInboxDraftsStore()`. Tests pass explicit overrides instead.
let cachedStore: InboxDraftsStore | null = null;

export const getInboxDraftsStore = (): InboxDraftsStore => {
	if (cachedStore) return cachedStore;
	cachedStore = createDefaultInboxDraftsStore();
	return cachedStore;
};

// Strictly for test isolation: a suite that exercises the singleton
// path can drop the cached instance between cases. NOT for
// production use.
export const resetInboxDraftsStoreForTests = (): void => {
	cachedStore = null;
};

// Lazy Dexie import keeps IDB code out of the SSR bundle and the
// initial app bundle. webpackChunkName hint (the same hint the
// cache store uses) makes the chunk easy to identify in bundle
// analyzer output.
const createLazyDexieInboxDraftsStore = (): InboxDraftsStore => {
	const ready = import(
		/* webpackChunkName: "inbox-drafts-dexie" */ "./dexie-store"
	).then(({ DexieInboxDraftsStore }) => new DexieInboxDraftsStore());
	return wrapStore(ready);
};

const wrapStore = (ready: Promise<InboxDraftsStore>): InboxDraftsStore => ({
	getDraft: (conversationId: string) =>
		ready.then((store) => store.getDraft(conversationId)),
	setDraft: (conversationId: string, body: string) =>
		ready.then((store) => store.setDraft(conversationId, body)),
	clearDraft: (conversationId: string) =>
		ready.then((store) => store.clearDraft(conversationId)),
	listAllDrafts: () => ready.then((store) => store.listAllDrafts()),
});
