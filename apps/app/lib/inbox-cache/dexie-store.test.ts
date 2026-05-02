import "fake-indexeddb/auto";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	DexieInboxCacheStore,
	type InboxCacheClearEventPayload,
} from "./dexie-store";
import { conversationKey, messageKey, scopeKey } from "./keys";
import type { InboxCacheMessageRecord } from "./types";

const WORKSPACE_A = "workspace-a";
const OWNER_A = "owner-a";
const OWNER_B = "owner-b";
const CONVERSATION_1 = "conversation-1";

const buildMessage = (overrides: {
	id: string;
	createdAt: string;
	workspaceId?: string;
	cacheOwnerId?: string;
	conversationId?: string;
	clientMessageId?: string;
	body?: string;
}): InboxCacheMessageRecord => {
	const workspaceId = overrides.workspaceId ?? WORKSPACE_A;
	const cacheOwnerId = overrides.cacheOwnerId ?? OWNER_A;
	const conversationId = overrides.conversationId ?? CONVERSATION_1;
	return {
		key: messageKey({
			workspaceId,
			cacheOwnerId,
			conversationId,
			messageId: overrides.id,
		}),
		scopeKey: scopeKey({ workspaceId, cacheOwnerId }),
		conversationKey: conversationKey({
			workspaceId,
			cacheOwnerId,
			conversationId,
		}),
		clientMessageKey: overrides.clientMessageId
			? `${workspaceId}\u001f${cacheOwnerId}\u001f${overrides.clientMessageId}`
			: undefined,
		workspaceId,
		cacheOwnerId,
		conversationId,
		messageId: overrides.id,
		createdAt: overrides.createdAt,
		clientMessageId: overrides.clientMessageId,
		raw: { id: overrides.id, body: overrides.body ?? "hello" },
	};
};

let dbCounter = 0;
const uniqueDbName = () => `bord-523-test-${dbCounter++}-${Date.now()}`;

describe("DexieInboxCacheStore", () => {
	let store: DexieInboxCacheStore;

	beforeEach(() => {
		store = new DexieInboxCacheStore({ dbName: uniqueDbName() });
	});

	afterEach(async () => {
		// Best-effort: vitest gives us a fresh fake-indexeddb per worker, but
		// closing keeps in-tab state clean.
		await store.clearWorkspace({
			workspaceId: WORKSPACE_A,
			cacheOwnerId: OWNER_A,
		});
		await store.clearWorkspace({
			workspaceId: WORKSPACE_A,
			cacheOwnerId: OWNER_B,
		});
		vi.restoreAllMocks();
	});

	it("returns the first 50 messages in (createdAt, id) ascending order", async () => {
		const records: InboxCacheMessageRecord[] = [];
		for (let index = 0; index < 250; index += 1) {
			records.push(
				buildMessage({
					id: `msg-${String(index).padStart(4, "0")}`,
					createdAt: `2026-04-29T10:${String(Math.floor(index / 60)).padStart(
						2,
						"0",
					)}:${String(index % 60).padStart(2, "0")}.000Z`,
				}),
			);
		}
		// Insert in reverse to prove the index sorts, not insertion order.
		await store.upsertMessages([...records].reverse());

		const page = await store.getMessagesPage({
			workspaceId: WORKSPACE_A,
			cacheOwnerId: OWNER_A,
			conversationId: CONVERSATION_1,
			limit: 50,
		});

		expect(page.messages).toHaveLength(50);
		expect(page.hasMore).toBe(true);
		expect(page.messages.map((message) => message.messageId)).toEqual(
			records.slice(0, 50).map((message) => message.messageId),
		);
		// Verify strictly ascending (createdAt, id).
		for (let index = 1; index < page.messages.length; index += 1) {
			const previous = page.messages[index - 1];
			const current = page.messages[index];
			expect(previous).toBeDefined();
			expect(current).toBeDefined();
			if (!previous || !current) continue;
			const previousKey = `${previous.createdAt}|${previous.messageId}`;
			const currentKey = `${current.createdAt}|${current.messageId}`;
			expect(previousKey < currentKey).toBe(true);
		}
	});

	it("paginates through all messages with after cursors with no duplicates or skips", async () => {
		const total = 130;
		const records: InboxCacheMessageRecord[] = [];
		for (let index = 0; index < total; index += 1) {
			records.push(
				buildMessage({
					id: `msg-${String(index).padStart(4, "0")}`,
					createdAt: `2026-04-29T11:00:00.${String(index).padStart(3, "0")}Z`,
				}),
			);
		}
		await store.upsertMessages(records);

		const seen: string[] = [];
		let after: { createdAt: string; id: string } | null = null;
		let pages = 0;
		// Cap iterations defensively.
		for (let iteration = 0; iteration < 20; iteration += 1) {
			const page = await store.getMessagesPage({
				workspaceId: WORKSPACE_A,
				cacheOwnerId: OWNER_A,
				conversationId: CONVERSATION_1,
				after,
				limit: 25,
			});
			pages += 1;
			for (const message of page.messages) {
				seen.push(message.messageId);
			}
			if (!page.hasMore) {
				expect(page.hasMore).toBe(false);
				break;
			}
			expect(page.nextAfter).not.toBeNull();
			after = page.nextAfter;
		}

		expect(seen).toHaveLength(total);
		expect(new Set(seen).size).toBe(total);
		expect(seen).toEqual(records.map((message) => message.messageId));
		expect(pages).toBeGreaterThan(1);
	});

	it("advances past tied createdAt entries using id as a tie-breaker", async () => {
		const tiedAt = "2026-04-29T12:00:00.000Z";
		const records = [
			buildMessage({ id: "msg-a", createdAt: tiedAt }),
			buildMessage({ id: "msg-b", createdAt: tiedAt }),
			buildMessage({ id: "msg-c", createdAt: "2026-04-29T12:00:01.000Z" }),
		];
		await store.upsertMessages(records);

		const firstPage = await store.getMessagesPage({
			workspaceId: WORKSPACE_A,
			cacheOwnerId: OWNER_A,
			conversationId: CONVERSATION_1,
			limit: 1,
		});
		expect(firstPage.messages.map((m) => m.messageId)).toEqual(["msg-a"]);
		expect(firstPage.hasMore).toBe(true);

		const secondPage = await store.getMessagesPage({
			workspaceId: WORKSPACE_A,
			cacheOwnerId: OWNER_A,
			conversationId: CONVERSATION_1,
			after: firstPage.nextAfter,
			limit: 1,
		});
		expect(secondPage.messages.map((m) => m.messageId)).toEqual(["msg-b"]);

		const thirdPage = await store.getMessagesPage({
			workspaceId: WORKSPACE_A,
			cacheOwnerId: OWNER_A,
			conversationId: CONVERSATION_1,
			after: secondPage.nextAfter,
			limit: 10,
		});
		expect(thirdPage.messages.map((m) => m.messageId)).toEqual(["msg-c"]);
		expect(thirdPage.hasMore).toBe(false);
	});

	it("wipes per-scope data and emits an inbox_cache_clear event on schema bump", async () => {
		const dbName = uniqueDbName();
		const v1 = new DexieInboxCacheStore({ dbName, schemaVersion: 1 });
		await v1.upsertMessages([
			buildMessage({ id: "msg-1", createdAt: "2026-04-29T13:00:00.000Z" }),
		]);
		expect(
			(
				await v1.getConversationMessages({
					workspaceId: WORKSPACE_A,
					cacheOwnerId: OWNER_A,
					conversationId: CONVERSATION_1,
				})
			).length,
		).toBe(1);

		const events: InboxCacheClearEventPayload[] = [];
		const v2 = new DexieInboxCacheStore({
			dbName,
			schemaVersion: 2,
			onClearEvent: (payload) => {
				events.push(payload);
			},
			hashCacheOwnerId: async (id) => `hash:${id}`,
		});

		const messages = await v2.getConversationMessages({
			workspaceId: WORKSPACE_A,
			cacheOwnerId: OWNER_A,
			conversationId: CONVERSATION_1,
		});
		expect(messages).toEqual([]);

		const snapshot = await v2.getSnapshot();
		const databaseRow = snapshot.metadata.find(
			(row) =>
				row.workspaceId === WORKSPACE_A &&
				row.cacheOwnerId === OWNER_A &&
				row.schemaVersion === 2,
		);
		expect(databaseRow).toBeDefined();

		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			workspace_id: WORKSPACE_A,
			cache_owner_id_hash: `hash:${OWNER_A}`,
			clear_reason: "schema_bump",
			previous_schema_version: 1,
			next_schema_version: 2,
		});
	});

	it("reconciles a canonical message into a single row by clientMessageId", async () => {
		await store.upsertMessages([
			buildMessage({
				id: "local-1",
				createdAt: "2026-04-29T14:00:00.000Z",
				clientMessageId: "abc",
				body: "optimistic",
			}),
		]);
		await store.upsertMessages([
			buildMessage({
				id: "server-1",
				createdAt: "2026-04-29T14:00:00.500Z",
				clientMessageId: "abc",
				body: "canonical",
			}),
		]);

		const messages = await store.getConversationMessages({
			workspaceId: WORKSPACE_A,
			cacheOwnerId: OWNER_A,
			conversationId: CONVERSATION_1,
		});
		expect(messages).toHaveLength(1);
		expect(messages[0]?.messageId).toBe("server-1");
		expect(messages[0]?.raw.body).toBe("canonical");
	});

	it("isolates range scans by cacheOwnerId even when conversationId collides", async () => {
		await store.upsertMessages([
			buildMessage({
				id: "owner-a-1",
				createdAt: "2026-04-29T15:00:00.000Z",
				cacheOwnerId: OWNER_A,
			}),
			buildMessage({
				id: "owner-a-2",
				createdAt: "2026-04-29T15:00:01.000Z",
				cacheOwnerId: OWNER_A,
			}),
		]);
		await store.upsertMessages([
			buildMessage({
				id: "owner-b-1",
				createdAt: "2026-04-29T15:00:00.000Z",
				cacheOwnerId: OWNER_B,
			}),
		]);

		const ownerAPage = await store.getMessagesPage({
			workspaceId: WORKSPACE_A,
			cacheOwnerId: OWNER_A,
			conversationId: CONVERSATION_1,
			limit: 50,
		});
		const ownerBPage = await store.getMessagesPage({
			workspaceId: WORKSPACE_A,
			cacheOwnerId: OWNER_B,
			conversationId: CONVERSATION_1,
			limit: 50,
		});

		expect(ownerAPage.messages.map((m) => m.messageId)).toEqual([
			"owner-a-1",
			"owner-a-2",
		]);
		expect(ownerBPage.messages.map((m) => m.messageId)).toEqual(["owner-b-1"]);
		// Sanity: no cross-contamination.
		expect(
			ownerAPage.messages.every((message) => message.cacheOwnerId === OWNER_A),
		).toBe(true);
		expect(
			ownerBPage.messages.every((message) => message.cacheOwnerId === OWNER_B),
		).toBe(true);
	});
});
