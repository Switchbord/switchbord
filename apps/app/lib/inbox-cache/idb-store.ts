import { conversationKey, scopeKey } from "./keys";
import { createMemoryInboxCacheStore } from "./memory-store";
import type {
	ConversationScope,
	InboxCacheConversationRecord,
	InboxCacheMessageRecord,
	InboxCacheMetadataRecord,
	InboxCacheScope,
	InboxCacheStore,
	InboxCacheStoreSnapshot,
	InboxCacheSyncStateRecord,
} from "./types";

const DB_NAME = "switchbord-inbox-cache";
const DB_VERSION = 1;

type StoreName = "conversations" | "messages" | "sync_state" | "cache_metadata";

export const isIndexedDBAvailable = () =>
	typeof globalThis !== "undefined" &&
	"indexedDB" in globalThis &&
	globalThis.indexedDB !== undefined &&
	globalThis.indexedDB !== null;

export const createDefaultInboxCacheStore = (): InboxCacheStore => {
	if (!isIndexedDBAvailable()) {
		return createMemoryInboxCacheStore();
	}

	return new IndexedDBInboxCacheStore();
};

export class IndexedDBInboxCacheStore implements InboxCacheStore {
	#dbPromise?: Promise<IDBDatabase>;

	async upsertConversations(
		records: readonly InboxCacheConversationRecord[],
	): Promise<void> {
		await this.withTransaction("conversations", "readwrite", (store) => {
			for (const record of records) {
				store.put(record);
			}
		});
	}

	async upsertMessages(
		records: readonly InboxCacheMessageRecord[],
	): Promise<void> {
		await this.withTransaction("messages", "readwrite", (store) => {
			const byClientMessageId = store.index("byClientMessageId");
			for (const record of records) {
				if (!record.clientMessageKey) {
					store.put(record);
					continue;
				}

				const request = byClientMessageId.getAll(record.clientMessageKey);
				request.onsuccess = () => {
					for (const existing of request.result as InboxCacheMessageRecord[]) {
						if (
							existing.key !== record.key &&
							existing.workspaceId === record.workspaceId &&
							existing.cacheOwnerId === record.cacheOwnerId &&
							existing.conversationId === record.conversationId
						) {
							store.delete(existing.key);
						}
					}
					store.put(record);
				};
			}
		});
	}

	async upsertSyncState(record: InboxCacheSyncStateRecord): Promise<void> {
		await this.withTransaction("sync_state", "readwrite", (store) => {
			store.put(record);
		});
	}

	async upsertMetadata(record: InboxCacheMetadataRecord): Promise<void> {
		await this.withTransaction("cache_metadata", "readwrite", (store) => {
			store.put(record);
		});
	}

	async getConversationMessages(
		scope: ConversationScope,
	): Promise<InboxCacheMessageRecord[]> {
		const records = await this.getAllByIndex<InboxCacheMessageRecord>(
			"messages",
			"byConversation",
			conversationKey(scope),
		);
		return records.filter((record) => inConversationScope(record, scope));
	}

	async getMessages(
		scope: InboxCacheScope,
	): Promise<InboxCacheMessageRecord[]> {
		const records = await this.getAllByIndex<InboxCacheMessageRecord>(
			"messages",
			"byScope",
			scopeKey(scope),
		);
		return records.filter((record) => inScope(record, scope));
	}

	async getConversations(
		scope: InboxCacheScope,
	): Promise<InboxCacheConversationRecord[]> {
		const records = await this.getAllByIndex<InboxCacheConversationRecord>(
			"conversations",
			"byScope",
			scopeKey(scope),
		);
		return records.filter((record) => inScope(record, scope));
	}

	async deleteMessages(keys: readonly string[]): Promise<number> {
		return this.deleteKeys("messages", keys);
	}

	async deleteConversations(keys: readonly string[]): Promise<number> {
		return this.deleteKeys("conversations", keys);
	}

	async deleteSyncStates(keys: readonly string[]): Promise<number> {
		return this.deleteKeys("sync_state", keys);
	}

	async clearWorkspace(scope: InboxCacheScope): Promise<void> {
		const [messages, conversations, syncStates, metadata] = await Promise.all([
			this.getMessages(scope),
			this.getConversations(scope),
			this.getAllByIndex<InboxCacheSyncStateRecord>(
				"sync_state",
				"byScope",
				scopeKey(scope),
			),
			this.getAllByIndex<InboxCacheMetadataRecord>(
				"cache_metadata",
				"byScope",
				scopeKey(scope),
			),
		]);

		await Promise.all([
			this.deleteMessages(messages.map((record) => record.key)),
			this.deleteConversations(conversations.map((record) => record.key)),
			this.deleteSyncStates(
				syncStates
					.filter((record) => inScope(record, scope))
					.map((record) => record.key),
			),
			this.deleteKeys(
				"cache_metadata",
				metadata
					.filter((record) => inScope(record, scope))
					.map((record) => record.key),
			),
		]);
	}

	async getSnapshot(): Promise<InboxCacheStoreSnapshot> {
		const [conversations, messages, syncStates, metadata] = await Promise.all([
			this.getAll<InboxCacheConversationRecord>("conversations"),
			this.getAll<InboxCacheMessageRecord>("messages"),
			this.getAll<InboxCacheSyncStateRecord>("sync_state"),
			this.getAll<InboxCacheMetadataRecord>("cache_metadata"),
		]);

		return { conversations, messages, syncStates, metadata };
	}

	private open(): Promise<IDBDatabase> {
		this.#dbPromise ??= new Promise((resolve, reject) => {
			const request = globalThis.indexedDB.open(DB_NAME, DB_VERSION);

			request.onupgradeneeded = () => {
				const db = request.result;
				createObjectStores(db);
			};
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
			request.onblocked = () =>
				reject(request.error ?? new Error("IndexedDB open blocked"));
		});

		return this.#dbPromise;
	}

	private async withTransaction(
		storeName: StoreName,
		mode: IDBTransactionMode,
		callback: (store: IDBObjectStore) => void,
	): Promise<void> {
		const db = await this.open();
		await new Promise<void>((resolve, reject) => {
			const tx = db.transaction(storeName, mode);
			callback(tx.objectStore(storeName));
			tx.oncomplete = () => resolve();
			tx.onerror = () => reject(tx.error);
			tx.onabort = () =>
				reject(tx.error ?? new Error("IndexedDB transaction aborted"));
		});
	}

	private async getAll<Record>(storeName: StoreName): Promise<Record[]> {
		const db = await this.open();
		return new Promise((resolve, reject) => {
			const request = db.transaction(storeName).objectStore(storeName).getAll();
			request.onsuccess = () => resolve(request.result as Record[]);
			request.onerror = () => reject(request.error);
		});
	}

	private async getAllByIndex<Record>(
		storeName: StoreName,
		indexName: string,
		key: string,
	): Promise<Record[]> {
		const db = await this.open();
		return new Promise((resolve, reject) => {
			const request = db
				.transaction(storeName)
				.objectStore(storeName)
				.index(indexName)
				.getAll(key);
			request.onsuccess = () => resolve(request.result as Record[]);
			request.onerror = () => reject(request.error);
		});
	}

	private async deleteKeys(
		storeName: StoreName,
		keys: readonly string[],
	): Promise<number> {
		if (keys.length === 0) {
			return 0;
		}

		await this.withTransaction(storeName, "readwrite", (store) => {
			for (const key of keys) {
				store.delete(key);
			}
		});
		return keys.length;
	}
}

const createObjectStores = (db: IDBDatabase) => {
	if (!db.objectStoreNames.contains("conversations")) {
		const store = db.createObjectStore("conversations", { keyPath: "key" });
		store.createIndex("byScope", "scopeKey", { unique: false });
		store.createIndex("byConversation", "conversationKey", { unique: true });
		store.createIndex("byLastMessageAt", "lastMessageAt", { unique: false });
	}
	if (!db.objectStoreNames.contains("messages")) {
		const store = db.createObjectStore("messages", { keyPath: "key" });
		store.createIndex("byScope", "scopeKey", { unique: false });
		store.createIndex("byConversation", "conversationKey", { unique: false });
		store.createIndex("byClientMessageId", "clientMessageKey", {
			unique: false,
		});
		store.createIndex("byCreatedAt", "createdAt", { unique: false });
	}
	if (!db.objectStoreNames.contains("sync_state")) {
		const store = db.createObjectStore("sync_state", { keyPath: "key" });
		store.createIndex("byScope", "scopeKey", { unique: false });
		store.createIndex("byConversation", "conversationKey", { unique: true });
	}
	if (!db.objectStoreNames.contains("cache_metadata")) {
		const store = db.createObjectStore("cache_metadata", { keyPath: "key" });
		store.createIndex("byScope", "scopeKey", { unique: true });
	}
};

const inScope = (record: InboxCacheScope, scope: InboxCacheScope) =>
	record.workspaceId === scope.workspaceId &&
	record.cacheOwnerId === scope.cacheOwnerId;

const inConversationScope = (
	record: ConversationScope,
	scope: ConversationScope,
) => inScope(record, scope) && record.conversationId === scope.conversationId;
