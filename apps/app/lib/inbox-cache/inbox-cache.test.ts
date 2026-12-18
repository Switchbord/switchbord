import { describe, expect, it, vi } from "vitest";
import {
	clearWorkspaceCache,
	createDefaultInboxCacheStore,
	createMemoryInboxCacheStore,
	getConversationMessagesFromCache,
	getLatestMessageWatermark,
	getLatestUpdatedWatermark,
	pruneWorkspaceCache,
	setLatestUpdatedWatermark,
	upsertConversations,
	upsertMessages,
} from "./index";

describe("inbox local cache primitives", () => {
	it("isolates cached messages and conversations by workspace and owner", async () => {
		const store = createMemoryInboxCacheStore();

		await upsertConversations({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversations: [conversation({ id: "conversation-1", unreadCount: 1 })],
		});
		await upsertConversations({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-b",
			conversations: [conversation({ id: "conversation-1", unreadCount: 9 })],
		});
		await upsertMessages({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
			messages: [message({ id: "message-1", body: "owner a" })],
		});
		await upsertMessages({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-b",
			conversationId: "conversation-1",
			messages: [message({ id: "message-1", body: "owner b" })],
		});

		const ownerAMessages = await getConversationMessagesFromCache({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
		});
		const ownerBMessages = await getConversationMessagesFromCache({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-b",
			conversationId: "conversation-1",
		});

		expect(ownerAMessages).toHaveLength(1);
		expect(ownerAMessages[0]?.raw.body).toBe("owner a");
		expect(ownerBMessages).toHaveLength(1);
		expect(ownerBMessages[0]?.raw.body).toBe("owner b");
	});

	it("upserts messages idempotently by normalized key", async () => {
		const store = createMemoryInboxCacheStore();
		const scope = {
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
		};

		await upsertMessages({
			...scope,
			messages: [message({ id: "message-1", body: "first" })],
		});
		await upsertMessages({
			...scope,
			messages: [message({ id: "message-1", body: "updated" })],
		});

		const cached = await getConversationMessagesFromCache(scope);
		expect(cached).toHaveLength(1);
		expect(cached[0]?.raw.body).toBe("updated");
	});

	it("replaces optimistic local messages by scoped clientMessageId", async () => {
		const store = createMemoryInboxCacheStore();
		const scope = {
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
		};

		await upsertMessages({
			...scope,
			messages: [
				message({
					id: "local-client-1",
					body: "optimistic",
					clientMessageId: "client-1",
				}),
			],
		});
		await upsertMessages({
			...scope,
			messages: [
				message({
					id: "server-message-1",
					body: "accepted",
					meta: { clientMessageId: "client-1" },
				}),
			],
		});

		const cached = await getConversationMessagesFromCache(scope);
		expect(cached).toHaveLength(1);
		expect(cached[0]?.messageId).toBe("server-message-1");
		expect(cached[0]?.raw.body).toBe("accepted");
		expect(cached[0]?.clientMessageId).toBe("client-1");
	});

	it("does not replace matching clientMessageId outside the cache owner scope", async () => {
		const store = createMemoryInboxCacheStore();
		const ownerAScope = {
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
		};
		const ownerBScope = {
			...ownerAScope,
			cacheOwnerId: "owner-b",
		};

		await upsertMessages({
			...ownerAScope,
			messages: [message({ id: "local-owner-a", clientMessageId: "client-1" })],
		});
		await upsertMessages({
			...ownerBScope,
			messages: [
				message({ id: "server-owner-b", clientMessageId: "client-1" }),
			],
		});

		await expect(
			getConversationMessagesFromCache(ownerAScope),
		).resolves.toHaveLength(1);
		expect(
			(await getConversationMessagesFromCache(ownerAScope))[0]?.messageId,
		).toBe("local-owner-a");
		expect(
			(await getConversationMessagesFromCache(ownerBScope))[0]?.messageId,
		).toBe("server-owner-b");
	});

	it("stores whitelisted message and media fields without blobs or data URLs", async () => {
		const store = createMemoryInboxCacheStore();
		const scope = {
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
		};
		const blob = new Blob(["binary"]);

		await upsertMessages({
			...scope,
			messages: [
				message({
					id: "message-1",
					debugBlob: blob,
					extra: "drop me",
					body: "kept",
					media: {
						type: "image",
						url: "data:image/png;base64,AAAA",
						caption: "caption kept",
						filename: "photo.png",
						sizeBytes: 123,
						blob,
						preview: "blob:https://example.test/local",
						bytes: new Uint8Array([1, 2, 3]),
					},
				}),
			],
		});

		const [cached] = await getConversationMessagesFromCache(scope);
		expect(cached?.raw).toEqual({
			id: "message-1",
			direction: "inbound",
			deliveryStatus: "delivered",
			authorLabel: "Customer",
			body: "kept",
			createdAt: "2026-04-29T10:00:00Z",
			media: {
				type: "image",
				caption: "caption kept",
				filename: "photo.png",
				sizeBytes: 123,
			},
		});
		expect(cached?.media).toEqual({
			type: "image",
			caption: "caption kept",
			filename: "photo.png",
			sizeBytes: 123,
		});
	});

	it("preserves interactive reply metadata for cached chat rendering", async () => {
		const store = createMemoryInboxCacheStore();
		const scope = {
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
		};

		await upsertMessages({
			...scope,
			messages: [
				message({
					body: "Family package",
					meta: {
						replyKind: "interactive_list",
						interactiveReplyId: "pkg_family",
						interactiveReplyTitle: "Family package",
						interactiveReplyDescription: "2 adults + children, seaside resorts",
					},
				}),
			],
		});

		const [cached] = await getConversationMessagesFromCache(scope);

		expect(cached?.raw.meta).toEqual({
			replyKind: "interactive_list",
			interactiveReplyId: "pkg_family",
			interactiveReplyTitle: "Family package",
			interactiveReplyDescription: "2 adults + children, seaside resorts",
		});
	});

	it("preserves AI-authored source-draft metadata for cached chat rendering", async () => {
		const store = createMemoryInboxCacheStore();
		const scope = {
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
		};

		await upsertMessages({
			...scope,
			messages: [
				message({
					body: "GB-Agent reply",
					meta: { sourceDraftId: "draft-1", aiGenerated: true },
				}),
			],
		});

		const [cached] = await getConversationMessagesFromCache(scope);

		expect(cached?.raw.meta).toEqual({
			sourceDraftId: "draft-1",
			aiGenerated: true,
		});
	});

	it("preserves unsupported-message metadata for cached chat rendering", async () => {
		const store = createMemoryInboxCacheStore();
		const scope = {
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
		};

		await upsertMessages({
			...scope,
			messages: [
				message({
					body: "[unsupported] Message type is currently not supported.",
					meta: {
						mediaType: "unsupported",
						unsupported: {
							type: "video_note",
							code: 131051,
							details: "Message type is currently not supported.",
						},
					},
				}),
			],
		});

		const [cached] = await getConversationMessagesFromCache(scope);

		expect(cached?.raw.meta).toEqual({
			mediaType: "unsupported",
			unsupported: {
				type: "video_note",
				code: 131051,
				details: "Message type is currently not supported.",
			},
		});
	});

	it("preserves Flow response metadata for cached chat rendering", async () => {
		const store = createMemoryInboxCacheStore();
		const scope = {
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
		};

		await upsertMessages({
			...scope,
			messages: [
				message({
					body: "Sent",
					meta: {
						replyKind: "interactive_flow",
						flowResponseRedacted: {
							party: "2 adulti e 1 bimbo",
							flow_token: "secret-token",
							nested: { email: "customer@example.com" },
						},
					},
				}),
			],
		});

		const [cached] = await getConversationMessagesFromCache(scope);

		expect(cached?.raw.meta).toEqual({
			replyKind: "interactive_flow",
			flowResponseRedacted: {
				party: "2 adulti e 1 bimbo",
				nested: { email: "customer@example.com" },
			},
		});
		expect(JSON.stringify(cached?.raw.meta)).not.toContain("secret-token");
	});

	it("returns conversation messages sorted by createdAt and id", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
			messages: [
				message({ id: "message-c", createdAt: "2026-04-29T10:00:02Z" }),
				message({ id: "message-b", createdAt: "2026-04-29T10:00:01Z" }),
				message({ id: "message-a", createdAt: "2026-04-29T10:00:01Z" }),
			],
		});

		const cached = await getConversationMessagesFromCache({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
		});

		expect(cached.map((item) => item.messageId)).toEqual([
			"message-a",
			"message-b",
			"message-c",
		]);
	});

	it("selects the latest cached message watermark by createdAt and id", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
			messages: [
				message({ id: "message-a", createdAt: "2026-04-29T10:00:01Z" }),
				message({ id: "message-c", createdAt: "2026-04-29T10:00:02Z" }),
				message({ id: "message-b", createdAt: "2026-04-29T10:00:02Z" }),
			],
		});

		await expect(
			getLatestMessageWatermark({
				store,
				workspaceId: "workspace-a",
				cacheOwnerId: "owner-a",
				conversationId: "conversation-1",
			}),
		).resolves.toMatchObject({
			messageId: "message-c",
			createdAt: "2026-04-29T10:00:02Z",
		});
	});

	it("minimizes cached conversation raw fields and nested contact data", async () => {
		const store = createMemoryInboxCacheStore();

		await upsertConversations({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversations: [
				conversation({
					contact: {
						id: "contact-1",
						name: "Customer",
						phoneNumber: "+155****4567",
						email: "customer@example.com",
						notes: "sensitive note",
						externalReferenceId: "crm-1",
					},
					clientContext: {
						travioPraticaId: "1066600",
						travioUrl: "https://new.travio.it/pratiche/detail/1066600",
						family: { childrenAges: [7, 11] },
						grossPriceCents: 428000,
					},
					contactContextRows: [
						{
							id: "field-ltv",
							key: "LTV",
							label: "LTV",
							value: "1000000",
							fieldType: "number",
							source: "custom_field",
							sortOrder: 1,
						},
					],
					notes: [{ body: "internal note" }],
					draftError: "raw error",
					subject: "private subject",
				}),
			],
		});

		const snapshot = await store.getSnapshot();
		const raw = snapshot.conversations[0]?.raw;
		expect(raw?.contact).toEqual({
			id: "contact-1",
			name: "Customer",
			phoneNumber: "+155****4567",
		});
		expect(raw).not.toHaveProperty("notes");
		expect(raw).not.toHaveProperty("draftError");
		expect(raw).not.toHaveProperty("subject");
		expect(raw).not.toHaveProperty("clientContext");
		expect(raw).not.toHaveProperty("contactContextRows");
		expect(raw?.contact).not.toHaveProperty("email");
		expect(raw?.contact).not.toHaveProperty("notes");
		expect(raw?.contact).not.toHaveProperty("externalReferenceId");
	});

	it("rejects negative prune limits before deleting cache records", async () => {
		const store = createMemoryInboxCacheStore();
		const scope = {
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
		};

		await upsertMessages({
			...scope,
			messages: [message({ id: "message-1" })],
		});

		await expect(
			pruneWorkspaceCache({
				store,
				workspaceId: "workspace-a",
				cacheOwnerId: "owner-a",
				maxMessagesPerConversation: -1,
			}),
		).rejects.toThrow(/maxMessagesPerConversation/);
		await expect(getConversationMessagesFromCache(scope)).resolves.toHaveLength(
			1,
		);
	});

	it("prunes a workspace by TTL and per-conversation count limits", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertConversations({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversations: [
				conversation({
					id: "conversation-old",
					lastMessageAt: "2026-04-20T10:00:00Z",
				}),
				conversation({
					id: "conversation-fresh",
					lastMessageAt: "2026-04-29T10:00:00Z",
				}),
			],
		});
		await upsertMessages({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-fresh",
			messages: [
				message({ id: "message-old", createdAt: "2026-04-20T10:00:00Z" }),
				message({ id: "message-1", createdAt: "2026-04-29T10:00:01Z" }),
				message({ id: "message-2", createdAt: "2026-04-29T10:00:02Z" }),
				message({ id: "message-3", createdAt: "2026-04-29T10:00:03Z" }),
			],
		});

		const result = await pruneWorkspaceCache({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			now: "2026-04-30T10:00:00Z",
			maxAgeMs: 2 * 24 * 60 * 60 * 1000,
			maxMessagesPerConversation: 2,
		});
		const cached = await getConversationMessagesFromCache({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-fresh",
		});

		expect(result.deletedMessages).toBe(2);
		expect(result.deletedConversations).toBe(1);
		expect(cached.map((item) => item.messageId)).toEqual([
			"message-2",
			"message-3",
		]);
	});

	it("keeps an active conversation's older messages: age expires whole conversations", async () => {
		const store = createMemoryInboxCacheStore();
		const scope = {
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-active",
		};
		await upsertMessages({
			...scope,
			messages: [
				message({ id: "message-march", createdAt: "2026-03-01T10:00:00Z" }),
				message({ id: "message-april", createdAt: "2026-04-29T10:00:00Z" }),
			],
		});

		await pruneWorkspaceCache({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			now: "2026-04-30T10:00:00Z",
			maxAgeMs: 30 * 24 * 60 * 60 * 1000,
		});

		const cached = await getConversationMessagesFromCache(scope);
		expect(cached.map((item) => item.messageId)).toEqual([
			"message-march",
			"message-april",
		]);
	});

	it("drops an inactive conversation with its sync cursors, so its next open reloads the latest window", async () => {
		const store = createMemoryInboxCacheStore();
		const scope = {
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-idle",
		};
		await upsertMessages({
			...scope,
			messages: [
				message({ id: "message-1", createdAt: "2026-03-01T10:00:00Z" }),
			],
		});
		await setLatestUpdatedWatermark({
			...scope,
			watermark: { updatedAt: "2026-03-01T10:00:00Z", messageId: "message-1" },
		});

		const result = await pruneWorkspaceCache({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			now: "2026-04-30T10:00:00Z",
			maxAgeMs: 30 * 24 * 60 * 60 * 1000,
		});

		expect(result.deletedMessages).toBe(1);
		expect(result.deletedSyncStates).toBe(1);
		await expect(getConversationMessagesFromCache(scope)).resolves.toEqual([]);
		await expect(getLatestUpdatedWatermark(scope)).resolves.toBeNull();
	});

	it("clears only the selected workspace and owner scope", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
			messages: [message({ id: "message-a" })],
		});
		await upsertMessages({
			store,
			workspaceId: "workspace-b",
			cacheOwnerId: "owner-a",
			conversationId: "conversation-1",
			messages: [message({ id: "message-b" })],
		});
		await upsertMessages({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-b",
			conversationId: "conversation-1",
			messages: [message({ id: "message-c" })],
		});

		await clearWorkspaceCache({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
		});

		await expect(
			getConversationMessagesFromCache({
				store,
				workspaceId: "workspace-a",
				cacheOwnerId: "owner-a",
				conversationId: "conversation-1",
			}),
		).resolves.toEqual([]);
		await expect(
			getConversationMessagesFromCache({
				store,
				workspaceId: "workspace-b",
				cacheOwnerId: "owner-a",
				conversationId: "conversation-1",
			}),
		).resolves.toHaveLength(1);
		await expect(
			getConversationMessagesFromCache({
				store,
				workspaceId: "workspace-a",
				cacheOwnerId: "owner-b",
				conversationId: "conversation-1",
			}),
		).resolves.toHaveLength(1);
	});

	it("does not crash when IndexedDB is unavailable", async () => {
		const indexedDBDescriptor = Object.getOwnPropertyDescriptor(
			globalThis,
			"indexedDB",
		);
		vi.stubGlobal("indexedDB", undefined);

		expect(() => createDefaultInboxCacheStore()).not.toThrow();
		const module = await import("./index");
		expect(module.isIndexedDBAvailable()).toBe(false);

		vi.unstubAllGlobals();
		if (indexedDBDescriptor) {
			Object.defineProperty(globalThis, "indexedDB", indexedDBDescriptor);
		}
	});
});

const conversation = (overrides: Record<string, unknown> = {}) => ({
	id: "conversation-1",
	lastMessageAt: "2026-04-29T10:00:00Z",
	updatedAt: "2026-04-29T10:00:00Z",
	unreadCount: 0,
	assignee: { id: "operator-1", name: "Ada" },
	...overrides,
});

const message = (overrides: Record<string, unknown> = {}) => ({
	id: "message-1",
	body: "hello",
	createdAt: "2026-04-29T10:00:00Z",
	direction: "inbound",
	deliveryStatus: "delivered",
	authorLabel: "Customer",
	...overrides,
});
