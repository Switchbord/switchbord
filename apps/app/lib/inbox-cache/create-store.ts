import { createMemoryInboxCacheStore } from "./memory-store";
import type {
	ConversationScope,
	GetMessagesPageInput,
	GetMessagesPageResult,
	InboxCacheConversationRecord,
	InboxCacheMessageRecord,
	InboxCacheMetadataRecord,
	InboxCacheScope,
	InboxCacheStore,
	InboxCacheStoreSnapshot,
	InboxCacheSyncStateRecord,
} from "./types";

export const isIndexedDBAvailable = () =>
	typeof globalThis !== "undefined" &&
	"indexedDB" in globalThis &&
	globalThis.indexedDB !== undefined &&
	globalThis.indexedDB !== null;

export const createDefaultInboxCacheStore = (): InboxCacheStore => {
	if (!isIndexedDBAvailable()) {
		return createMemoryInboxCacheStore();
	}
	return createLazyDexieInboxCacheStore();
};

const createLazyDexieInboxCacheStore = (): InboxCacheStore => {
	const ready = import(
		/* webpackChunkName: "inbox-cache-dexie" */ "./dexie-store"
	).then(({ DexieInboxCacheStore }) => {
		// TODO(BORD-523 follow-up): wire a real PostHog capture for
		// `inbox_cache_clear` from the inbox client shell. Until that lands the
		// schema-bump wipe is silent.
		return new DexieInboxCacheStore();
	});
	return wrapStore(ready);
};

const wrapStore = (ready: Promise<InboxCacheStore>): InboxCacheStore => ({
	upsertConversations: (records: readonly InboxCacheConversationRecord[]) =>
		ready.then((store) => store.upsertConversations(records)),
	upsertMessages: (records: readonly InboxCacheMessageRecord[]) =>
		ready.then((store) => store.upsertMessages(records)),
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
	getMessagesPage: (
		input: GetMessagesPageInput,
	): Promise<GetMessagesPageResult> =>
		ready.then((store) => store.getMessagesPage(input)),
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
