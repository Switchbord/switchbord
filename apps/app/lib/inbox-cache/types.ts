// BORD-512/BORD-513 P1: a single Dexie-owned schema version. Replaces the
// previous pair of INBOX_CACHE_DB_VERSION (Dexie version chain) and
// INBOX_CACHE_SCHEMA_VERSION (homegrown clear-on-bump comparator). Bumping
// this is enough to drive a Dexie upgrade; clears now flow exclusively
// from Dexie open failures (see DexieInboxCacheStore version_error path).
export const INBOX_CACHE_VERSION = 3;

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
	| JsonPrimitive
	| readonly JsonValue[]
	| { readonly [key: string]: JsonValue };

export type SerializableRecord = Record<string, JsonValue>;

export interface InboxCacheScope {
	readonly workspaceId: string;
	readonly cacheOwnerId: string;
}

export interface ConversationScope extends InboxCacheScope {
	readonly conversationId: string;
}

export interface MessageScope extends ConversationScope {
	readonly messageId: string;
}

export interface InboxCacheConversationRecord extends ConversationScope {
	readonly key: string;
	readonly scopeKey: string;
	readonly conversationKey: string;
	readonly lastMessageAt: string;
	readonly updatedAt: string;
	readonly unreadCount: number;
	readonly archivedAt?: string | null;
	readonly closedAt?: string | null;
	readonly assignee?: JsonValue;
	readonly assignees?: JsonValue;
	readonly raw: SerializableRecord;
}

export interface InboxCacheMessageRecord extends MessageScope {
	readonly key: string;
	readonly scopeKey: string;
	readonly conversationKey: string;
	readonly clientMessageKey?: string;
	readonly createdAt: string;
	readonly clientMessageId?: string;
	readonly media?: SerializableRecord;
	readonly raw: SerializableRecord;
}

export interface InboxCacheSyncStateRecord extends ConversationScope {
	readonly key: string;
	readonly scopeKey: string;
	readonly conversationKey: string;
	readonly latestMessageCreatedAt?: string;
	readonly latestMessageId?: string;
	// BORD-513: status-mutation watermark, advanced by the
	// updatedAfter status-reconcile pass. Tracked separately from the
	// createdAt watermark so a delta sync can't clobber it.
	readonly latestMessageUpdatedAt?: string;
	readonly latestMessageUpdatedId?: string;
	readonly latestConversationUpdatedAt?: string;
	readonly lastSyncedAt: string;
}

export interface InboxCacheMetadataRecord extends InboxCacheScope {
	readonly key: string;
	readonly scopeKey: string;
	readonly schemaVersion: number;
	readonly createdAt: string;
	readonly lastPrunedAt?: string;
}

export interface LatestMessageWatermark {
	readonly createdAt: string;
	readonly messageId: string;
}

// BORD-780 P2-A: observable contract for per-conversation message
// subscriptions. Mirrors RxJS's `Unsubscribable` minus the rest of
// the Observer<T> surface — we only need `next()` semantics today.
export interface InboxCacheMessageSubscription {
	unsubscribe(): void;
}

export interface SubscribeToConversationMessagesInput
	extends ConversationScope {
	readonly onChange: () => void;
}

export interface InboxCacheOperatorRecord extends InboxCacheScope {
	readonly key: string;
	readonly scopeKey: string;
	readonly operatorId: string;
	readonly name: string;
	readonly email: string;
	readonly avatar: string | null;
	readonly role: string;
	readonly openConversationCount: number;
	readonly cachedAt: string;
}

export interface InboxCacheStoreSnapshot {
	readonly conversations: readonly InboxCacheConversationRecord[];
	readonly messages: readonly InboxCacheMessageRecord[];
	readonly syncStates: readonly InboxCacheSyncStateRecord[];
	readonly metadata: readonly InboxCacheMetadataRecord[];
	readonly operators?: readonly InboxCacheOperatorRecord[];
}

export interface InboxCacheStore {
	upsertConversations(
		records: readonly InboxCacheConversationRecord[],
	): Promise<void>;
	upsertMessages(records: readonly InboxCacheMessageRecord[]): Promise<void>;
	replaceOperators(
		scope: InboxCacheScope,
		records: readonly InboxCacheOperatorRecord[],
	): Promise<void>;
	upsertOperators(records: readonly InboxCacheOperatorRecord[]): Promise<void>;
	upsertSyncState(record: InboxCacheSyncStateRecord): Promise<void>;
	upsertMetadata(record: InboxCacheMetadataRecord): Promise<void>;
	getConversationMessages(
		scope: ConversationScope,
	): Promise<InboxCacheMessageRecord[]>;
	getMessages(scope: InboxCacheScope): Promise<InboxCacheMessageRecord[]>;
	getConversations(
		scope: InboxCacheScope,
	): Promise<InboxCacheConversationRecord[]>;
	getOperators(scope: InboxCacheScope): Promise<InboxCacheOperatorRecord[]>;
	getMessagesPage(input: GetMessagesPageInput): Promise<GetMessagesPageResult>;
	// BORD-512: O(1) descending range scan on the
	// [cacheOwnerId+workspaceId+conversationId+createdAt+id] compound index.
	// Replaces the previous full-conversation load + JS sort.
	getLatestMessageWatermark(
		scope: ConversationScope,
	): Promise<LatestMessageWatermark | null>;
	// BORD-513: read a single conversation's sync_state row directly
	// instead of pulling the full store snapshot.
	getSyncStateByConversation(
		scope: ConversationScope,
	): Promise<InboxCacheSyncStateRecord | null>;
	// BORD-780 P2-A: subscribe to message-set changes for one conversation.
	// Fires once on subscribe (initial state) and again on every write that
	// affects the queried scope. The Dexie implementation is backed by
	// `liveQuery`; the memory store fires from its `upsertMessages` /
	// `clearWorkspace` / `pruneForeignOwners` write paths. Callers MUST
	// call `unsubscribe()` on cleanup. Optional so legacy / partial stores
	// can degrade gracefully (consumers fall back to one-shot reads).
	subscribeToConversationMessages?(
		input: SubscribeToConversationMessagesInput,
	): InboxCacheMessageSubscription;
	// BORD-513: transactional read-modify-write for sync_state so two
	// concurrent watermark writers (delta + status-reconcile) cannot
	// clobber each other.
	mergeSyncState(
		scope: ConversationScope,
		partial: Partial<
			Pick<
				InboxCacheSyncStateRecord,
				| "latestMessageCreatedAt"
				| "latestMessageId"
				| "latestMessageUpdatedAt"
				| "latestMessageUpdatedId"
				| "latestConversationUpdatedAt"
			>
		>,
	): Promise<InboxCacheSyncStateRecord>;
	deleteMessages(keys: readonly string[]): Promise<number>;
	deleteConversations(keys: readonly string[]): Promise<number>;
	deleteSyncStates(keys: readonly string[]): Promise<number>;
	clearWorkspace(scope: InboxCacheScope): Promise<void>;
	// BORD-512 P2-D: delete all rows across all tables where
	// `cacheOwnerId` differs from the active operator. Operates
	// transactionally and returns deletion counts so the caller
	// can emit telemetry. See `pruneForeignOwners` in `prune.ts`
	// for the top-level helper that wraps this in scope-validation
	// plus PostHog event emission.
	pruneForeignOwners?(input: {
		readonly keepCacheOwnerId: string;
	}): Promise<PruneForeignOwnersStoreResult>;
	getSnapshot(): Promise<InboxCacheStoreSnapshot>;
}

// BORD-512 P2-D: per-table deletion counts returned by the store's
// `pruneForeignOwners` implementation. The top-level wrapper in
// `prune.ts` flattens these into a single `deletedRows` total for
// PostHog while preserving the breakdown for tests.
export interface PruneForeignOwnersStoreResult {
	readonly deletedMessages: number;
	readonly deletedConversations: number;
	readonly deletedSyncStates: number;
	readonly deletedOperators: number;
	readonly deletedMetadata: number;
}

export interface MessagePageCursor {
	readonly createdAt: string;
	readonly id: string;
}

export interface GetMessagesPageInput extends ConversationScope {
	readonly after?: MessagePageCursor | null;
	readonly before?: MessagePageCursor | null;
	readonly limit: number;
}

export interface GetMessagesPageResult {
	readonly messages: readonly InboxCacheMessageRecord[];
	readonly hasMore: boolean;
	readonly nextAfter: MessagePageCursor | null;
	readonly nextBefore: MessagePageCursor | null;
}

export interface InboxCacheStoreOptions {
	readonly now?: () => string;
}

export interface UpsertConversationsInput extends InboxCacheScope {
	readonly store?: InboxCacheStore;
	readonly conversations: readonly Record<string, unknown>[];
	now?: string;
}

export interface UpsertMessagesInput extends ConversationScope {
	readonly store?: InboxCacheStore;
	readonly messages: readonly Record<string, unknown>[];
	now?: string;
}

export interface GetConversationMessagesInput extends ConversationScope {
	readonly store?: InboxCacheStore;
}

export interface GetLatestMessageWatermarkInput extends ConversationScope {
	readonly store?: InboxCacheStore;
}

export interface ClearWorkspaceCacheInput extends InboxCacheScope {
	readonly store?: InboxCacheStore;
	// BORD-512 P2-B: surfaces the trigger (signed_out / user_switch /
	// workspace_switch / manual) so the lifecycle hook and any other
	// caller can emit an `inbox_cache_clear` event with an explanatory
	// `clear_reason`. Defaults to "manual" — the original meaning when
	// callers were limited to scheduled prune cycles.
	readonly reason?:
		| "signed_out"
		| "user_switch"
		| "workspace_switch"
		| "manual";
}

export interface PruneWorkspaceCacheInput extends InboxCacheScope {
	readonly store?: InboxCacheStore;
	readonly now?: string;
	readonly maxAgeMs?: number;
	readonly maxMessagesPerConversation?: number;
	readonly maxConversations?: number;
}

export interface PruneWorkspaceCacheResult {
	readonly deletedMessages: number;
	readonly deletedConversations: number;
	readonly deletedSyncStates: number;
}

// BORD-512 P2-D: top-level helper input. `keepCacheOwnerId` is the
// active operator's id — everything else gets deleted.
export interface PruneForeignOwnersInput {
	readonly store?: InboxCacheStore;
	readonly keepCacheOwnerId: string;
}

// BORD-512 P2-D: top-level helper result. Aggregates the per-table
// store result + a single `deletedRows` total used for PostHog
// telemetry. `supportedByStore` is false when the store is a legacy
// instance that hasn't implemented `pruneForeignOwners` yet — the
// caller can fall back to a no-op without throwing.
export interface PruneForeignOwnersResult {
	readonly supportedByStore: boolean;
	readonly deletedRows: number;
	readonly deletedMessages: number;
	readonly deletedConversations: number;
	readonly deletedSyncStates: number;
	readonly deletedOperators: number;
	readonly deletedMetadata: number;
}
