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
	MessagePageCursor,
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
