import { describe, expect, it, vi } from "vitest";
import {
	INBOX_CACHE_DB_NAME,
	INBOX_DRAFTS_DB_NAME,
	INBOX_STORE_STORAGE_KEY,
	inboxTabsStorageKey,
	resetLocalInboxState,
	savedViewsStorageKey,
} from "./inbox-local-state";

class MemoryStorage implements Storage {
	private readonly values = new Map<string, string>();
	get length() {
		return this.values.size;
	}
	clear(): void {
		this.values.clear();
	}
	getItem(key: string): string | null {
		return this.values.get(key) ?? null;
	}
	key(index: number): string | null {
		return [...this.values.keys()][index] ?? null;
	}
	removeItem(key: string): void {
		this.values.delete(key);
	}
	setItem(key: string, value: string): void {
		this.values.set(key, value);
	}
}

const createIndexedDbMock = () => {
	const deleteDatabase = vi.fn((_name: string) => {
		const request = {} as IDBOpenDBRequest;
		queueMicrotask(() => request.onsuccess?.call(request, {} as Event));
		return request;
	});
	return { deleteDatabase } as unknown as IDBFactory;
};

describe("resetLocalInboxState", () => {
	it("clears only inbox-scoped browser storage and deletes the inbox IndexedDB", async () => {
		const storage = new MemoryStorage();
		storage.setItem(INBOX_STORE_STORAGE_KEY, "persisted inbox store");
		storage.setItem(savedViewsStorageKey("ws-1"), "views");
		storage.setItem(inboxTabsStorageKey("ws-1"), "tabs");
		storage.setItem("switchbord:unrelated", "keep");
		storage.setItem("posthog", "keep");
		const indexedDb = createIndexedDbMock();

		await resetLocalInboxState({ storage, indexedDb });

		expect(storage.getItem(INBOX_STORE_STORAGE_KEY)).toBeNull();
		expect(storage.getItem(savedViewsStorageKey("ws-1"))).toBeNull();
		expect(storage.getItem(inboxTabsStorageKey("ws-1"))).toBeNull();
		expect(storage.getItem("switchbord:unrelated")).toBe("keep");
		expect(storage.getItem("posthog")).toBe("keep");
		// The drafts DB is a sibling concern to the cache DB; reset
		// must clear both so a sign-out / workspace-switch wipes
		// the operator's drafts along with the conversation
		// cache.
		expect(indexedDb.deleteDatabase).toHaveBeenCalledWith(INBOX_CACHE_DB_NAME);
		expect(indexedDb.deleteDatabase).toHaveBeenCalledWith(INBOX_DRAFTS_DB_NAME);
	});
});
