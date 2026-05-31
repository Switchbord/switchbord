// BORD-780 P2-A: tests for MemoryInboxCacheStore's
// subscribeToConversationMessages observer pattern. Verifies write
// paths fan out to subscribers, scope isolation holds, unsubscribe
// is honored, and lifecycle wipes (clearWorkspace,
// pruneForeignOwners) notify affected scopes.

import { describe, expect, it, vi } from "vitest";
import {
	clearWorkspaceCache,
	createMemoryInboxCacheStore,
	pruneForeignOwners,
	upsertMessages,
} from "./index";
import type {
	InboxCacheStore,
	SubscribeToConversationMessagesInput,
} from "./types";

// BORD-780 P2-A: `subscribeToConversationMessages` is optional on the
// store interface (legacy / partial stores degrade gracefully). The
// memory store always implements it, so this narrowing helper lets
// tests call the method without per-site non-null assertions.
const subscribe = (
	store: InboxCacheStore,
	input: SubscribeToConversationMessagesInput,
) => {
	const fn = store.subscribeToConversationMessages;
	if (!fn) throw new Error("expected store.subscribeToConversationMessages");
	return fn.call(store, input);
};

const SCOPE_A = {
	workspaceId: "ws-1",
	cacheOwnerId: "owner-1",
	conversationId: "conv-1",
};
const SCOPE_OTHER_CONV = { ...SCOPE_A, conversationId: "conv-2" };
const SCOPE_OTHER_OWNER = { ...SCOPE_A, cacheOwnerId: "owner-2" };
const SCOPE_OTHER_WS = { ...SCOPE_A, workspaceId: "ws-2" };

const message = (overrides: Record<string, unknown> = {}) => ({
	id: "msg-1",
	body: "hello",
	createdAt: "2026-04-29T10:00:00.000Z",
	direction: "inbound",
	deliveryStatus: "delivered",
	authorLabel: "Customer",
	...overrides,
});

describe("MemoryInboxCacheStore.subscribeToConversationMessages", () => {
	it("fires once synchronously on subscribe (initial emit)", () => {
		const store = createMemoryInboxCacheStore();
		const onChange = vi.fn();
		const sub = subscribe(store, {
			...SCOPE_A,
			onChange,
		});
		expect(onChange).toHaveBeenCalledTimes(1);
		sub.unsubscribe();
	});

	it("fires again when upsertMessages writes to the subscribed scope", async () => {
		const store = createMemoryInboxCacheStore();
		const onChange = vi.fn();
		const sub = subscribe(store, {
			...SCOPE_A,
			onChange,
		});
		onChange.mockClear();
		await upsertMessages({
			store,
			...SCOPE_A,
			messages: [message({ id: "m-1" })],
		});
		expect(onChange).toHaveBeenCalledTimes(1);
		sub.unsubscribe();
	});

	it("does NOT fire when upsertMessages writes to a different conversation", async () => {
		const store = createMemoryInboxCacheStore();
		const onChange = vi.fn();
		const sub = subscribe(store, {
			...SCOPE_A,
			onChange,
		});
		onChange.mockClear();
		await upsertMessages({
			store,
			...SCOPE_OTHER_CONV,
			messages: [message({ id: "m-other-conv" })],
		});
		expect(onChange).not.toHaveBeenCalled();
		sub.unsubscribe();
	});

	it("does NOT fire when upsertMessages writes to a different owner", async () => {
		const store = createMemoryInboxCacheStore();
		const onChange = vi.fn();
		const sub = subscribe(store, {
			...SCOPE_A,
			onChange,
		});
		onChange.mockClear();
		await upsertMessages({
			store,
			...SCOPE_OTHER_OWNER,
			messages: [message({ id: "m-other-owner" })],
		});
		expect(onChange).not.toHaveBeenCalled();
		sub.unsubscribe();
	});

	it("does NOT fire when upsertMessages writes to a different workspace", async () => {
		const store = createMemoryInboxCacheStore();
		const onChange = vi.fn();
		const sub = subscribe(store, {
			...SCOPE_A,
			onChange,
		});
		onChange.mockClear();
		await upsertMessages({
			store,
			...SCOPE_OTHER_WS,
			messages: [message({ id: "m-other-ws" })],
		});
		expect(onChange).not.toHaveBeenCalled();
		sub.unsubscribe();
	});

	it("stops firing after unsubscribe", async () => {
		const store = createMemoryInboxCacheStore();
		const onChange = vi.fn();
		const sub = subscribe(store, {
			...SCOPE_A,
			onChange,
		});
		onChange.mockClear();
		sub.unsubscribe();
		await upsertMessages({
			store,
			...SCOPE_A,
			messages: [message({ id: "m-late" })],
		});
		expect(onChange).not.toHaveBeenCalled();
	});

	it("supports multiple subscribers on the same scope", async () => {
		const store = createMemoryInboxCacheStore();
		const a = vi.fn();
		const b = vi.fn();
		const subA = subscribe(store, {
			...SCOPE_A,
			onChange: a,
		});
		const subB = subscribe(store, {
			...SCOPE_A,
			onChange: b,
		});
		a.mockClear();
		b.mockClear();
		await upsertMessages({
			store,
			...SCOPE_A,
			messages: [message({ id: "m-1" })],
		});
		expect(a).toHaveBeenCalledTimes(1);
		expect(b).toHaveBeenCalledTimes(1);
		subA.unsubscribe();
		a.mockClear();
		b.mockClear();
		await upsertMessages({
			store,
			...SCOPE_A,
			messages: [message({ id: "m-2" })],
		});
		expect(a).not.toHaveBeenCalled();
		expect(b).toHaveBeenCalledTimes(1);
		subB.unsubscribe();
	});

	it("fires once per scope even when a batch upsert touches the same conversation multiple times", async () => {
		const store = createMemoryInboxCacheStore();
		const onChange = vi.fn();
		const sub = subscribe(store, {
			...SCOPE_A,
			onChange,
		});
		onChange.mockClear();
		await upsertMessages({
			store,
			...SCOPE_A,
			messages: [
				message({ id: "m-1" }),
				message({ id: "m-2", createdAt: "2026-04-29T10:01:00.000Z" }),
				message({ id: "m-3", createdAt: "2026-04-29T10:02:00.000Z" }),
			],
		});
		expect(onChange).toHaveBeenCalledTimes(1);
		sub.unsubscribe();
	});

	it("fires on clearWorkspace when the cleared (workspaceId, cacheOwnerId) matches the subscribed scope", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE_A,
			messages: [message({ id: "m-1" })],
		});
		const onChange = vi.fn();
		const sub = subscribe(store, {
			...SCOPE_A,
			onChange,
		});
		onChange.mockClear();
		await clearWorkspaceCache({
			store,
			workspaceId: SCOPE_A.workspaceId,
			cacheOwnerId: SCOPE_A.cacheOwnerId,
			reason: "manual",
		});
		expect(onChange).toHaveBeenCalledTimes(1);
		sub.unsubscribe();
	});

	it("does NOT fire on clearWorkspace for a different (workspaceId, cacheOwnerId) pair", async () => {
		const store = createMemoryInboxCacheStore();
		const onChange = vi.fn();
		const sub = subscribe(store, {
			...SCOPE_A,
			onChange,
		});
		onChange.mockClear();
		await clearWorkspaceCache({
			store,
			workspaceId: SCOPE_OTHER_OWNER.workspaceId,
			cacheOwnerId: SCOPE_OTHER_OWNER.cacheOwnerId,
			reason: "manual",
		});
		expect(onChange).not.toHaveBeenCalled();
		sub.unsubscribe();
	});

	it("fires on pruneForeignOwners when the subscribed scope is a foreign owner", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE_OTHER_OWNER,
			messages: [message({ id: "m-foreign" })],
		});
		const onChange = vi.fn();
		const sub = subscribe(store, {
			...SCOPE_OTHER_OWNER,
			onChange,
		});
		onChange.mockClear();
		await pruneForeignOwners({
			store,
			keepCacheOwnerId: SCOPE_A.cacheOwnerId,
		});
		expect(onChange).toHaveBeenCalledTimes(1);
		sub.unsubscribe();
	});

	it("does NOT fire on pruneForeignOwners when the subscribed scope IS the keep operator", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE_OTHER_OWNER,
			messages: [message({ id: "m-foreign" })],
		});
		const onChange = vi.fn();
		const sub = subscribe(store, {
			...SCOPE_A,
			onChange,
		});
		onChange.mockClear();
		await pruneForeignOwners({
			store,
			keepCacheOwnerId: SCOPE_A.cacheOwnerId,
		});
		expect(onChange).not.toHaveBeenCalled();
		sub.unsubscribe();
	});

	// BORD-780 P2-A: deleteMessages must notify subscribers whose scope
	// owned the deleted rows. This path is exercised by the clientMessageKey
	// reconciliation inside upsertMessages (which calls deleteMessages on
	// stale rows before inserting the new one) AND by pruneWorkspaceCache.
	// HIGH-1 from the pre-PR adversarial review.
	it("fires on deleteMessages when a subscribed-scope row is deleted (BORD-780)", async () => {
		const store = createMemoryInboxCacheStore();
		// Seed two messages so we have something to delete.
		await upsertMessages({
			store,
			...SCOPE_A,
			messages: [
				message({ id: "to-delete", createdAt: "2026-04-29T10:00:00.000Z" }),
				message({ id: "to-keep", createdAt: "2026-04-29T10:01:00.000Z" }),
			],
		});
		const targetKey = Array.from(store.messages.keys()).find((k) =>
			k.endsWith("\u001fto-delete"),
		);
		expect(targetKey).toBeDefined();
		const onChange = vi.fn();
		const sub = subscribe(store, { ...SCOPE_A, onChange });
		onChange.mockClear();
		const deletedCount = await store.deleteMessages([targetKey as string]);
		expect(deletedCount).toBe(1);
		expect(onChange).toHaveBeenCalledTimes(1);
		sub.unsubscribe();
	});

	it("does NOT fire on deleteMessages for a key in a different scope (BORD-780)", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertMessages({
			store,
			...SCOPE_OTHER_OWNER,
			messages: [
				message({ id: "foreign", createdAt: "2026-04-29T10:00:00.000Z" }),
			],
		});
		const foreignKey = Array.from(store.messages.keys()).find((k) =>
			k.endsWith("\u001fforeign"),
		);
		expect(foreignKey).toBeDefined();
		const onChange = vi.fn();
		const sub = subscribe(store, { ...SCOPE_A, onChange });
		onChange.mockClear();
		await store.deleteMessages([foreignKey as string]);
		expect(onChange).not.toHaveBeenCalled();
		sub.unsubscribe();
	});

	it("does not throw if a subscriber callback throws — subsequent subscribers still fire", async () => {
		const store = createMemoryInboxCacheStore();
		const broken = vi.fn(() => {
			throw new Error("boom");
		});
		const ok = vi.fn();
		const subA = subscribe(store, {
			...SCOPE_A,
			onChange: broken,
		});
		const subB = subscribe(store, {
			...SCOPE_A,
			onChange: ok,
		});
		broken.mockClear();
		ok.mockClear();
		await expect(
			upsertMessages({
				store,
				...SCOPE_A,
				messages: [message({ id: "m-after-broken" })],
			}),
		).resolves.not.toThrow();
		expect(broken).toHaveBeenCalledTimes(1);
		expect(ok).toHaveBeenCalledTimes(1);
		subA.unsubscribe();
		subB.unsubscribe();
	});
});
