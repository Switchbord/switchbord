import { conversationKey, scopeKey } from "./keys";
import type {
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
	PruneForeignOwnersStoreResult,
	SubscribeToConversationMessagesInput,
} from "./types";

// BORD-780 P2-A: subscriber-map key per ConversationScope. Matches the
// shape used by `readyGates` in the Dexie store — `\u001f` is the ASCII
// unit-separator, vanishingly unlikely to appear in any real id.
const conversationSubscriberKey = (scope: ConversationScope): string =>
	`${scope.cacheOwnerId}\u001f${scope.workspaceId}\u001f${scope.conversationId}`;

export class MemoryInboxCacheStore implements InboxCacheStore {
	readonly conversations = new Map<string, InboxCacheConversationRecord>();
	readonly messages = new Map<string, InboxCacheMessageRecord>();
	readonly syncStates = new Map<string, InboxCacheSyncStateRecord>();
	readonly metadata = new Map<string, InboxCacheMetadataRecord>();
	readonly operators = new Map<string, InboxCacheOperatorRecord>();
	// BORD-780 P2-A: per-conversation subscribers. Keyed by
	// `conversationSubscriberKey(scope)`. The value is the set of
	// callbacks registered for that exact (cacheOwnerId, workspaceId,
	// conversationId) tuple — writes to OTHER scopes never touch
	// these callbacks.
	private readonly conversationSubscribers = new Map<string, Set<() => void>>();

	async upsertConversations(
		records: readonly InboxCacheConversationRecord[],
	): Promise<void> {
		for (const record of records) {
			this.conversations.set(record.key, record);
		}
	}

	async upsertMessages(
		records: readonly InboxCacheMessageRecord[],
	): Promise<void> {
		// BORD-780 P2-A: track which conversation scopes received writes
		// so we can notify subscribers exactly once per scope at the end,
		// even when a batch touches the same conversation multiple times
		// (e.g. via clientMessageKey dedupe).
		const touchedScopes = new Set<string>();
		const scopeByKey = new Map<string, ConversationScope>();
		for (const record of records) {
			if (record.clientMessageKey) {
				for (const [key, existing] of this.messages) {
					if (
						key !== record.key &&
						existing.clientMessageKey === record.clientMessageKey &&
						existing.workspaceId === record.workspaceId &&
						existing.cacheOwnerId === record.cacheOwnerId &&
						existing.conversationId === record.conversationId
					) {
						this.messages.delete(key);
					}
				}
			}
			this.messages.set(record.key, record);
			const scope: ConversationScope = {
				workspaceId: record.workspaceId,
				cacheOwnerId: record.cacheOwnerId,
				conversationId: record.conversationId,
			};
			const key = conversationSubscriberKey(scope);
			if (!touchedScopes.has(key)) {
				touchedScopes.add(key);
				scopeByKey.set(key, scope);
			}
		}
		for (const key of touchedScopes) {
			const scope = scopeByKey.get(key);
			if (scope) this.notifyConversationSubscribers(scope);
		}
	}

	async replaceOperators(
		{ workspaceId, cacheOwnerId }: InboxCacheScope,
		records: readonly InboxCacheOperatorRecord[],
	): Promise<void> {
		for (const [key, record] of this.operators) {
			if (
				record.workspaceId === workspaceId &&
				record.cacheOwnerId === cacheOwnerId
			) {
				this.operators.delete(key);
			}
		}
		await this.upsertOperators(records);
	}

	async upsertOperators(
		records: readonly InboxCacheOperatorRecord[],
	): Promise<void> {
		for (const record of records) {
			this.operators.set(record.key, record);
		}
	}

	async upsertSyncState(record: InboxCacheSyncStateRecord): Promise<void> {
		this.syncStates.set(record.key, record);
	}

	async upsertMetadata(record: InboxCacheMetadataRecord): Promise<void> {
		this.metadata.set(record.key, record);
	}

	async getConversationMessages({
		workspaceId,
		cacheOwnerId,
		conversationId,
	}: ConversationScope): Promise<InboxCacheMessageRecord[]> {
		return Array.from(this.messages.values()).filter(
			(record) =>
				record.workspaceId === workspaceId &&
				record.cacheOwnerId === cacheOwnerId &&
				record.conversationId === conversationId,
		);
	}

	async getMessages({
		workspaceId,
		cacheOwnerId,
	}: InboxCacheScope): Promise<InboxCacheMessageRecord[]> {
		return Array.from(this.messages.values()).filter(
			(record) =>
				record.workspaceId === workspaceId &&
				record.cacheOwnerId === cacheOwnerId,
		);
	}

	async getConversations({
		workspaceId,
		cacheOwnerId,
	}: InboxCacheScope): Promise<InboxCacheConversationRecord[]> {
		return Array.from(this.conversations.values()).filter(
			(record) =>
				record.workspaceId === workspaceId &&
				record.cacheOwnerId === cacheOwnerId,
		);
	}

	async getOperators({
		workspaceId,
		cacheOwnerId,
	}: InboxCacheScope): Promise<InboxCacheOperatorRecord[]> {
		return Array.from(this.operators.values()).filter(
			(record) =>
				record.workspaceId === workspaceId &&
				record.cacheOwnerId === cacheOwnerId,
		);
	}

	async getMessagesPage(
		input: GetMessagesPageInput,
	): Promise<GetMessagesPageResult> {
		const { workspaceId, cacheOwnerId, conversationId, after, before, limit } =
			input;
		const inScope = Array.from(this.messages.values()).filter(
			(record) =>
				record.workspaceId === workspaceId &&
				record.cacheOwnerId === cacheOwnerId &&
				record.conversationId === conversationId,
		);
		const sorted = [...inScope].sort(
			(left, right) =>
				left.createdAt.localeCompare(right.createdAt) ||
				left.messageId.localeCompare(right.messageId),
		);
		const filtered = sorted.filter((record) => {
			if (after && !cursorAfter(record, after)) return false;
			if (before && !cursorBefore(record, before)) return false;
			return true;
		});
		const safeLimit = Number.isFinite(limit) ? limit : Number.MAX_SAFE_INTEGER;
		const sliced = filtered.slice(0, safeLimit);
		const hasMore = filtered.length > sliced.length;
		const last = sliced[sliced.length - 1];
		const first = sliced[0];
		return {
			messages: sliced,
			hasMore,
			nextAfter: last
				? { createdAt: last.createdAt, id: last.messageId }
				: null,
			nextBefore: first
				? { createdAt: first.createdAt, id: first.messageId }
				: null,
		};
	}

	async getLatestMessageWatermark({
		workspaceId,
		cacheOwnerId,
		conversationId,
	}: ConversationScope): Promise<LatestMessageWatermark | null> {
		let latest: InboxCacheMessageRecord | null = null;
		for (const record of this.messages.values()) {
			if (
				record.workspaceId !== workspaceId ||
				record.cacheOwnerId !== cacheOwnerId ||
				record.conversationId !== conversationId
			) {
				continue;
			}
			if (!latest) {
				latest = record;
				continue;
			}
			const cmp = record.createdAt.localeCompare(latest.createdAt);
			if (
				cmp > 0 ||
				(cmp === 0 && record.messageId.localeCompare(latest.messageId) > 0)
			) {
				latest = record;
			}
		}
		if (!latest) return null;
		return { createdAt: latest.createdAt, messageId: latest.messageId };
	}

	async getSyncStateByConversation({
		workspaceId,
		cacheOwnerId,
		conversationId,
	}: ConversationScope): Promise<InboxCacheSyncStateRecord | null> {
		for (const record of this.syncStates.values()) {
			if (
				record.workspaceId === workspaceId &&
				record.cacheOwnerId === cacheOwnerId &&
				record.conversationId === conversationId
			) {
				return record;
			}
		}
		return null;
	}

	async mergeSyncState(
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
	): Promise<InboxCacheSyncStateRecord> {
		// BORD-513: synchronous critical section. JS is single-threaded so
		// concurrent callers cannot interleave any code between the read and
		// the write here — we deliberately do not `await` anything inside.
		const { workspaceId, cacheOwnerId, conversationId } = scope;
		const keyValue = conversationKey(scope);
		const scopeKeyValue = scopeKey(scope);
		let existing: InboxCacheSyncStateRecord | null = null;
		for (const record of this.syncStates.values()) {
			if (
				record.workspaceId === workspaceId &&
				record.cacheOwnerId === cacheOwnerId &&
				record.conversationId === conversationId
			) {
				existing = record;
				break;
			}
		}
		// Spread existing first so any future InboxCacheSyncStateRecord
		// field survives merges automatically; scope/key carries re-pin
		// tenancy invariants and the partial overlay applies last.
		const next: InboxCacheSyncStateRecord = {
			...(existing ?? {}),
			key: keyValue,
			scopeKey: scopeKeyValue,
			conversationKey: keyValue,
			workspaceId,
			cacheOwnerId,
			conversationId,
			...stripUndefined(partial),
			lastSyncedAt: new Date().toISOString(),
		};
		this.syncStates.set(next.key, next);
		return next;
	}

	async deleteMessages(keys: readonly string[]): Promise<number> {
		// BORD-780 P2-A: capture the scopes of the rows about to be
		// deleted so we can notify subscribers AFTER deletion. Lookup
		// is O(keys × messages.size); for memory-store usage this is
		// bounded by test sizes (< 1k) so it's fine. The Dexie impl
		// uses liveQuery's transactional observability instead.
		const touchedScopes = new Map<string, ConversationScope>();
		for (const key of keys) {
			const record = this.messages.get(key);
			if (!record) continue;
			const scope: ConversationScope = {
				workspaceId: record.workspaceId,
				cacheOwnerId: record.cacheOwnerId,
				conversationId: record.conversationId,
			};
			touchedScopes.set(conversationSubscriberKey(scope), scope);
		}
		const deleted = deleteKeys(this.messages, keys);
		for (const scope of touchedScopes.values()) {
			this.notifyConversationSubscribers(scope);
		}
		return deleted;
	}

	async deleteConversations(keys: readonly string[]): Promise<number> {
		return deleteKeys(this.conversations, keys);
	}

	async deleteSyncStates(keys: readonly string[]): Promise<number> {
		return deleteKeys(this.syncStates, keys);
	}

	async clearWorkspace({
		workspaceId,
		cacheOwnerId,
	}: InboxCacheScope): Promise<void> {
		for (const [key, record] of this.conversations) {
			if (
				record.workspaceId === workspaceId &&
				record.cacheOwnerId === cacheOwnerId
			) {
				this.conversations.delete(key);
			}
		}
		for (const [key, record] of this.messages) {
			if (
				record.workspaceId === workspaceId &&
				record.cacheOwnerId === cacheOwnerId
			) {
				this.messages.delete(key);
			}
		}
		for (const [key, record] of this.syncStates) {
			if (
				record.workspaceId === workspaceId &&
				record.cacheOwnerId === cacheOwnerId
			) {
				this.syncStates.delete(key);
			}
		}
		for (const [key, record] of this.metadata) {
			if (
				record.workspaceId === workspaceId &&
				record.cacheOwnerId === cacheOwnerId
			) {
				this.metadata.delete(key);
			}
		}
		for (const [key, record] of this.operators) {
			if (
				record.workspaceId === workspaceId &&
				record.cacheOwnerId === cacheOwnerId
			) {
				this.operators.delete(key);
			}
		}
		// BORD-780 P2-A: notify any subscribers whose scope falls under
		// the cleared (workspaceId, cacheOwnerId) pair. The subscribers
		// will see an empty message set on their next read.
		this.notifyMatchingSubscribers(
			(scope) =>
				scope.workspaceId === workspaceId &&
				scope.cacheOwnerId === cacheOwnerId,
		);
	}

	// BORD-512 P2-D: parity implementation for the in-memory store.
	// Production traffic uses the Dexie store; this exists for tests
	// and for the non-Dexie fallback path (private/incognito mode or
	// when IndexedDB is unavailable).
	async pruneForeignOwners({
		keepCacheOwnerId,
	}: {
		keepCacheOwnerId: string;
	}): Promise<PruneForeignOwnersStoreResult> {
		const deletedFromMap = <T extends { readonly cacheOwnerId: string }>(
			map: Map<string, T>,
		): number => {
			let count = 0;
			for (const [key, record] of map) {
				if (record.cacheOwnerId !== keepCacheOwnerId) {
					map.delete(key);
					count += 1;
				}
			}
			return count;
		};
		const deletedConversations = deletedFromMap(this.conversations);
		const deletedMessages = deletedFromMap(this.messages);
		const deletedSyncStates = deletedFromMap(this.syncStates);
		const deletedOperators = deletedFromMap(this.operators);
		const deletedMetadata = deletedFromMap(this.metadata);
		// BORD-780 P2-A: notify any subscribers whose scope was just
		// wiped (i.e. their cacheOwnerId is NOT the keep operator).
		// Their next read will return [].
		this.notifyMatchingSubscribers(
			(scope) => scope.cacheOwnerId !== keepCacheOwnerId,
		);
		return {
			deletedConversations,
			deletedMessages,
			deletedSyncStates,
			deletedOperators,
			deletedMetadata,
		};
	}

	// BORD-780 P2-A: register a callback that fires on every write
	// touching the queried scope. Fires once synchronously on subscribe
	// so the consumer can populate its initial state from the same
	// codepath as updates. Returns an `unsubscribe()` that removes the
	// callback and cleans up empty subscriber sets.
	subscribeToConversationMessages({
		workspaceId,
		cacheOwnerId,
		conversationId,
		onChange,
	}: SubscribeToConversationMessagesInput): InboxCacheMessageSubscription {
		const key = conversationSubscriberKey({
			workspaceId,
			cacheOwnerId,
			conversationId,
		});
		let set = this.conversationSubscribers.get(key);
		if (!set) {
			set = new Set();
			this.conversationSubscribers.set(key, set);
		}
		set.add(onChange);
		// Initial emit. Wrapped in try/catch so a buggy subscriber doesn't
		// crash the constructor caller.
		try {
			onChange();
		} catch {
			// Defensive: subscriber errors must never propagate.
		}
		return {
			unsubscribe: () => {
				const current = this.conversationSubscribers.get(key);
				if (!current) return;
				current.delete(onChange);
				if (current.size === 0) {
					this.conversationSubscribers.delete(key);
				}
			},
		};
	}

	// BORD-780 P2-A: fire all callbacks registered for exactly this
	// (cacheOwnerId, workspaceId, conversationId) tuple. Errors in any
	// one callback are swallowed so writes never fail because of a
	// buggy subscriber.
	private notifyConversationSubscribers(scope: ConversationScope): void {
		const set = this.conversationSubscribers.get(
			conversationSubscriberKey(scope),
		);
		if (!set) return;
		// Snapshot the set into an array — a subscriber that calls
		// `unsubscribe()` from its own callback would otherwise
		// mutate the live Set mid-iteration.
		for (const cb of Array.from(set)) {
			try {
				cb();
			} catch {
				// Defensive: see above.
			}
		}
	}

	// BORD-780 P2-A: fire callbacks for every subscribed scope that
	// matches the predicate. Used by clearWorkspace / pruneForeignOwners
	// where the write touches multiple scopes at once.
	private notifyMatchingSubscribers(
		predicate: (scope: ConversationScope) => boolean,
	): void {
		for (const [key, set] of this.conversationSubscribers) {
			// Reverse the key encoding to reconstruct the scope. Cheaper
			// than tracking an inverse index because the subscriber map
			// is bounded by mounted thread panes — typically 1.
			const [cacheOwnerId, workspaceId, conversationId] = key.split("\u001f");
			if (!cacheOwnerId || !workspaceId || !conversationId) continue;
			const scope: ConversationScope = {
				cacheOwnerId,
				workspaceId,
				conversationId,
			};
			if (!predicate(scope)) continue;
			for (const cb of Array.from(set)) {
				try {
					cb();
				} catch {
					// Defensive.
				}
			}
		}
	}

	async getSnapshot(): Promise<InboxCacheStoreSnapshot> {
		return {
			conversations: Array.from(this.conversations.values()),
			messages: Array.from(this.messages.values()),
			syncStates: Array.from(this.syncStates.values()),
			metadata: Array.from(this.metadata.values()),
			operators: Array.from(this.operators.values()),
		};
	}
}

export const createMemoryInboxCacheStore = () => new MemoryInboxCacheStore();

const deleteKeys = <Value>(
	map: Map<string, Value>,
	keys: readonly string[],
) => {
	let deleted = 0;
	for (const key of keys) {
		if (map.delete(key)) {
			deleted += 1;
		}
	}
	return deleted;
};

const stripUndefined = <T extends Record<string, unknown>>(value: T): T => {
	const next = {} as Record<string, unknown>;
	for (const [key, raw] of Object.entries(value)) {
		if (raw !== undefined) next[key] = raw;
	}
	return next as T;
};

const cursorAfter = (
	record: InboxCacheMessageRecord,
	cursor: MessagePageCursor,
) => {
	const cmp = record.createdAt.localeCompare(cursor.createdAt);
	if (cmp !== 0) return cmp > 0;
	return record.messageId.localeCompare(cursor.id) > 0;
};

const cursorBefore = (
	record: InboxCacheMessageRecord,
	cursor: MessagePageCursor,
) => {
	const cmp = record.createdAt.localeCompare(cursor.createdAt);
	if (cmp !== 0) return cmp < 0;
	return record.messageId.localeCompare(cursor.id) < 0;
};
