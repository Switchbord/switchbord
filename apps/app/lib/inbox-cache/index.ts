// BORD-513 Phase 4 — re-export from the components/inbox layer so
// downstream consumers can import the bridge from the cache barrel.
// The bridge module itself is "use client".
export type {
	BridgeRealtimeBroadcastsToCacheInput,
	RealtimeBroadcastEvent,
	RealtimeCacheBridge,
	RealtimeCacheBridgeMetric,
} from "../../components/inbox/realtime-cache-bridge";
export {
	bridgeRealtimeBroadcastsToCache,
	LAST_DISPATCH_LRU_CAP,
} from "../../components/inbox/realtime-cache-bridge";
export type {
	SyncConversationMessagesInput,
	SyncConversationMessagesMode,
	SyncConversationMessagesResult,
	SyncStatus,
} from "./conversation-sync";
export {
	hashMessagesForDivergence,
	syncConversationMessages,
} from "./conversation-sync";
export { upsertConversations } from "./conversations";
export type { InboxCacheStoreMode } from "./create-store";
export {
	createDefaultInboxCacheStore,
	getInboxCacheStore,
	getInboxCacheStoreMode,
	isIndexedDBAvailable,
	resetInboxCacheStoreForTests,
} from "./create-store";
export type {
	DexieInboxCacheStoreOptions,
	InboxCacheClearEventPayload,
} from "./dexie-store";
export { DexieInboxCacheStore } from "./dexie-store";
export type { InboxCacheFlags } from "./flags";
export { getInboxCacheFlags } from "./flags";
export {
	createMemoryInboxCacheStore,
	MemoryInboxCacheStore,
} from "./memory-store";
export type {
	GetLatestUpdatedWatermarkInput,
	LatestUpdatedMessageWatermark,
	SetLatestUpdatedWatermarkInput,
} from "./messages";
export {
	getConversationMessagesFromCache,
	getLatestMessageWatermark,
	getLatestUpdatedWatermark,
	setLatestUpdatedWatermark,
	upsertMessages,
} from "./messages";
export type { CachedOperatorInfo } from "./operators";
export {
	clearCachedOperators,
	getCachedOperators,
	replaceCachedOperators,
	sanitizeOperatorInfo,
	upsertCachedOperators,
} from "./operators";
export type { InboxCacheEventName } from "./posthog";
export {
	captureBridgeDispatch,
	captureBridgeLruEvict,
	captureBridgeQueueDrop,
	captureCacheClearEvent,
	captureCacheEvent,
	INBOX_CACHE_BRIDGE_DISPATCH_EVENT,
	INBOX_CACHE_BRIDGE_LRU_EVICT_EVENT,
	INBOX_CACHE_BRIDGE_QUEUE_DROP_EVENT,
} from "./posthog";
export {
	clearWorkspaceCache,
	pruneForeignOwners,
	pruneWorkspaceCache,
} from "./prune";
export type {
	ConversationScope,
	GetMessagesPageInput,
	GetMessagesPageResult,
	InboxCacheConversationRecord,
	InboxCacheMessageRecord,
	InboxCacheMessageSubscription,
	InboxCacheMetadataRecord,
	InboxCacheOperatorRecord,
	InboxCacheScope,
	InboxCacheStore,
	InboxCacheStoreSnapshot,
	InboxCacheSyncStateRecord,
	LatestMessageWatermark,
	MessagePageCursor,
	PruneForeignOwnersInput,
	PruneForeignOwnersResult,
	PruneForeignOwnersStoreResult,
	PruneWorkspaceCacheResult,
	SubscribeToConversationMessagesInput,
} from "./types";
export { INBOX_CACHE_VERSION } from "./types";
export type {
	InboxCacheLifecycleApi,
	UseInboxCacheLifecycleOptions,
} from "./use-cache-lifecycle";
export {
	getInboxCacheLifecycleGeneration,
	resetInboxCacheLifecycleGenerationForTests,
	useInboxCacheLifecycle,
} from "./use-cache-lifecycle";
export type {
	UseCachedConversationOptions,
	UseCachedConversationResult,
	UseCachedConversationStatus,
} from "./use-cached-conversation";
export { useCachedConversation } from "./use-cached-conversation";
export type {
	LiveConversationStatus,
	UseLiveConversationMessagesOptions,
	UseLiveConversationMessagesResult,
} from "./use-live-conversation-messages";
export { useLiveConversationMessages } from "./use-live-conversation-messages";
