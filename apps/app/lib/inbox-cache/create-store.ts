import { createMemoryInboxCacheStore } from "./memory-store";
import type {
	ConversationScope,
	GetMessagesPageInput,
	GetMessagesPageResult,
	InboxCacheConversationRecord,
	InboxCacheMessageRecord,
	InboxCacheMetadataRecord,
	InboxCacheOperatorRecord,
	InboxCacheScope,
	InboxCacheStore,
	InboxCacheStoreSnapshot,
	InboxCacheSyncStateRecord,
	LatestMessageWatermark,
} from "./types";

export const isIndexedDBAvailable = () =>
	typeof globalThis !== "undefined" &&
	"indexedDB" in globalThis &&
	globalThis.indexedDB !== undefined &&
	globalThis.indexedDB !== null;

// BORD-512/BORD-513 P1: surface the chosen backend mode for telemetry.
// Used by hosts that want to log which store implementation the tab
// is running against; deeper observability lands in P2.
export type InboxCacheStoreMode = "indexeddb" | "memory";

export const getInboxCacheStoreMode = (): InboxCacheStoreMode =>
	isIndexedDBAvailable() ? "indexeddb" : "memory";

/**
 * Prefer `getInboxCacheStore()` — this constructor builds a fresh store
 * every call and is intended for tests / explicit isolation. Production
 * code should use the singleton so every helper, hook, and bridge in
 * the tab shares one underlying Dexie instance.
 */
export const createDefaultInboxCacheStore = (): InboxCacheStore => {
	if (!isIndexedDBAvailable()) {
		return createMemoryInboxCacheStore();
	}
	return createLazyDexieInboxCacheStore();
};

// BORD-512/BORD-513 P1: module-level singleton. One store per tab,
// lazily created on first access. Every production caller goes through
// `getInboxCacheStore()`. Tests still pass explicit `store` overrides.
let cachedStore: InboxCacheStore | null = null;

export const getInboxCacheStore = (): InboxCacheStore => {
	if (cachedStore) return cachedStore;
	cachedStore = createDefaultInboxCacheStore();
	return cachedStore;
};

// BORD-512/BORD-513 P1: exposed strictly for test isolation so a suite
// that exercises the singleton path can drop the cached instance
// between cases. NOT for production use.
export const resetInboxCacheStoreForTests = (): void => {
	cachedStore = null;
};

const createLazyDexieInboxCacheStore = (): InboxCacheStore => {
	const ready = import(
		/* webpackChunkName: "inbox-cache-dexie" */ "./dexie-store"
	).then(async ({ DexieInboxCacheStore }) => {
		// BORD-512: route schema-bump / manual / quota / version_error
		// wipes through the PostHog wrapper so we can alarm on
		// unexpected mass clears. The wrapper degrades to a no-op when
		// PostHog is not loaded.
		const { captureCacheClearEvent } = await import("./posthog");
		return new DexieInboxCacheStore({ onClearEvent: captureCacheClearEvent });
	});
	return wrapStore(ready);
};

const wrapStore = (ready: Promise<InboxCacheStore>): InboxCacheStore => ({
	upsertConversations: (records: readonly InboxCacheConversationRecord[]) =>
		ready.then((store) => store.upsertConversations(records)),
	upsertMessages: (records: readonly InboxCacheMessageRecord[]) =>
		ready.then((store) => store.upsertMessages(records)),
	replaceOperators: (
		scope: InboxCacheScope,
		records: readonly InboxCacheOperatorRecord[],
	) => ready.then((store) => store.replaceOperators(scope, records)),
	upsertOperators: (records: readonly InboxCacheOperatorRecord[]) =>
		ready.then((store) => store.upsertOperators(records)),
	upsertSyncState: (record: InboxCacheSyncStateRecord) =>
		ready.then((store) => store.upsertSyncState(record)),
	upsertMetadata: (record: InboxCacheMetadataRecord) =>
		ready.then((store) => store.upsertMetadata(record)),
	getConversationMessages: (scope: ConversationScope) =>
		ready.then((store) => store.getConversationMessages(scope)),
	getMessages: (scope: InboxCacheScope) =>
		ready.then((store) => store.getMessages(scope)),
	getConversations: (scope: InboxCacheScope) =>
		ready.then((store) => store.getConversations(scope)),
	getOperators: (scope: InboxCacheScope) =>
		ready.then((store) => store.getOperators(scope)),
	getMessagesPage: (
		input: GetMessagesPageInput,
	): Promise<GetMessagesPageResult> =>
		ready.then((store) => store.getMessagesPage(input)),
	getLatestMessageWatermark: (
		scope: ConversationScope,
	): Promise<LatestMessageWatermark | null> =>
		ready.then((store) => store.getLatestMessageWatermark(scope)),
	getSyncStateByConversation: (scope: ConversationScope) =>
		ready.then((store) => store.getSyncStateByConversation(scope)),
	mergeSyncState: (
		scope: ConversationScope,
		partial: Parameters<InboxCacheStore["mergeSyncState"]>[1],
	) => ready.then((store) => store.mergeSyncState(scope, partial)),
	deleteMessages: (keys: readonly string[]) =>
		ready.then((store) => store.deleteMessages(keys)),
	deleteConversations: (keys: readonly string[]) =>
		ready.then((store) => store.deleteConversations(keys)),
	deleteSyncStates: (keys: readonly string[]) =>
		ready.then((store) => store.deleteSyncStates(keys)),
	clearWorkspace: (scope: InboxCacheScope) =>
		ready.then((store) => store.clearWorkspace(scope)),
	getSnapshot: (): Promise<InboxCacheStoreSnapshot> =>
		ready.then((store) => store.getSnapshot()),
});
