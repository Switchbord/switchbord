export const INBOX_STORE_STORAGE_KEY = "switchbord-inbox";
export const SAVED_VIEWS_STORAGE_KEY_PREFIX = "switchbord:saved-views";
export const INBOX_TABS_STORAGE_PREFIX = "switchbord.inbox.tabs.";
export const INBOX_CACHE_DB_NAME = "switchbord-inbox-cache";
// Separate IndexedDB database for inbox composer drafts. Distinct
// from INBOX_CACHE_DB_NAME because drafts are a personal, ephemeral
// concern — they don't need to participate in cache lifecycle
// (workspace-switch, signed-out, foreign-owner prune) the way the
// conversation/message cache does.
export const INBOX_DRAFTS_DB_NAME = "switchbord-inbox-drafts";

export const savedViewsStorageKey = (workspaceId: string): string =>
	`${SAVED_VIEWS_STORAGE_KEY_PREFIX}:${workspaceId}`;

export const inboxTabsStorageKey = (workspaceId: string): string =>
	`${INBOX_TABS_STORAGE_PREFIX}${workspaceId}`;

const removeLocalStoragePrefix = (storage: Storage, prefix: string) => {
	const keys: string[] = [];
	for (let index = 0; index < storage.length; index += 1) {
		const key = storage.key(index);
		if (key?.startsWith(prefix)) {
			keys.push(key);
		}
	}
	for (const key of keys) {
		storage.removeItem(key);
	}
};

const deleteIndexedDb = (
	indexedDb: IDBFactory,
	databaseName: string,
): Promise<void> =>
	new Promise((resolve) => {
		const request = indexedDb.deleteDatabase(databaseName);
		request.onsuccess = () => resolve();
		request.onerror = () => resolve();
		request.onblocked = () => resolve();
	});

export const resetLocalInboxState = async ({
	storage = typeof window === "undefined" ? null : window.localStorage,
	indexedDb = typeof window === "undefined" ? null : window.indexedDB,
}: {
	readonly storage?: Storage | null;
	readonly indexedDb?: IDBFactory | null;
} = {}): Promise<void> => {
	if (storage) {
		storage.removeItem(INBOX_STORE_STORAGE_KEY);
		removeLocalStoragePrefix(storage, `${SAVED_VIEWS_STORAGE_KEY_PREFIX}:`);
		removeLocalStoragePrefix(storage, INBOX_TABS_STORAGE_PREFIX);
	}
	if (indexedDb) {
		await deleteIndexedDb(indexedDb, INBOX_CACHE_DB_NAME);
		await deleteIndexedDb(indexedDb, INBOX_DRAFTS_DB_NAME);
	}
};
