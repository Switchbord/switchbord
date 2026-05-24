import { conversationKey, scopeKey } from "./keys";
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
	MessagePageCursor,
	PruneForeignOwnersStoreResult,
} from "./types";

export class MemoryInboxCacheStore implements InboxCacheStore {
	readonly conversations = new Map<string, InboxCacheConversationRecord>();
	readonly messages = new Map<string, InboxCacheMessageRecord>();
	readonly syncStates = new Map<string, InboxCacheSyncStateRecord>();
	readonly metadata = new Map<string, InboxCacheMetadataRecord>();
	readonly operators = new Map<string, InboxCacheOperatorRecord>();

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
		return deleteKeys(this.messages, keys);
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
		return {
			deletedConversations,
			deletedMessages,
			deletedSyncStates,
			deletedOperators,
			deletedMetadata,
		};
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
