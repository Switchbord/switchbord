import { describe, expect, it } from "vitest";
import {
	clearCachedOperators,
	createMemoryInboxCacheStore,
	getCachedOperators,
	replaceCachedOperators,
	sanitizeOperatorInfo,
	upsertCachedOperators,
} from "./inbox-cache/index";

describe("inbox cached operators", () => {
	it("persists workspace operators by workspace and cache owner", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertCachedOperators({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			operators: [
				{
					id: "operator-1",
					name: "Ada Operator",
					email: "ada@example.com",
					avatar: null,
					role: "agent",
					openConversationCount: 4,
				},
			],
			now: "2026-05-01T12:00:00.000Z",
		});
		await upsertCachedOperators({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-b",
			operators: [
				{
					id: "operator-1",
					name: "Other Owner View",
					email: "other@example.com",
					avatar: null,
					role: "agent",
					openConversationCount: 0,
				},
			],
			now: "2026-05-01T12:01:00.000Z",
		});

		const cached = await getCachedOperators({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
		});

		expect(cached.map((operator) => operator.name)).toEqual(["Ada Operator"]);
		expect(cached[0]?.cachedAt).toBe("2026-05-01T12:00:00.000Z");
	});

	it("sanitizes uuid-like names so cached assignment menus do not render raw ids", async () => {
		const store = createMemoryInboxCacheStore();
		await upsertCachedOperators({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
			operators: [
				{
					id: "123e4567-e89b-12d3-a456-426614174000",
					name: "123e4567-e89b-12d3-a456-426614174000",
					email: "123e4567-e89b-12d3-a456-426614174000",
					avatar: null,
					role: "agent",
					openConversationCount: 0,
				},
			],
			now: "2026-05-01T12:00:00.000Z",
		});

		const cached = await getCachedOperators({
			store,
			workspaceId: "workspace-a",
			cacheOwnerId: "owner-a",
		});

		expect(cached[0]?.name).toBe("Operator");
		expect(cached[0]?.email).toBe("");
	});

	it("sanitizes authoritative roster entries before rendering menus", () => {
		const sanitized = sanitizeOperatorInfo({
			id: "123e4567-e89b-12d3-a456-426614174000",
			name: "123e4567-e89b-12d3-a456-426614174000",
			email: "123e4567-e89b-12d3-a456-426614174000",
			avatar: null,
			role: "agent",
			openConversationCount: 0,
		});

		expect(sanitized.name).toBe("Operator");
		expect(sanitized.email).toBe("");
	});

	it("replaces a scoped roster and removes operators absent from the authoritative response", async () => {
		const store = createMemoryInboxCacheStore();
		const scope = { workspaceId: "workspace-a", cacheOwnerId: "owner-a" };
		await replaceCachedOperators({
			store,
			...scope,
			operators: [
				operator({ id: "operator-stale", name: "Stale Operator" }),
				operator({ id: "operator-kept", name: "Kept Before" }),
			],
			now: "2026-05-01T12:00:00.000Z",
		});

		await replaceCachedOperators({
			store,
			...scope,
			operators: [operator({ id: "operator-kept", name: "Kept After" })],
			now: "2026-05-01T12:05:00.000Z",
		});

		const cached = await getCachedOperators({ store, ...scope });
		expect(cached.map((item) => item.id)).toEqual(["operator-kept"]);
		expect(cached[0]?.name).toBe("Kept After");
	});

	it("clears scoped operators when the authoritative roster is empty or access is revoked", async () => {
		const store = createMemoryInboxCacheStore();
		const scope = { workspaceId: "workspace-a", cacheOwnerId: "owner-a" };
		await replaceCachedOperators({
			store,
			...scope,
			operators: [operator({ id: "operator-1", name: "Ada Operator" })],
		});

		await replaceCachedOperators({ store, ...scope, operators: [] });
		expect(await getCachedOperators({ store, ...scope })).toEqual([]);

		await replaceCachedOperators({
			store,
			...scope,
			operators: [operator({ id: "operator-2", name: "Grace Operator" })],
		});
		await clearCachedOperators({ store, ...scope });
		expect(await getCachedOperators({ store, ...scope })).toEqual([]);
	});
});

const operator = (overrides: {
	readonly id: string;
	readonly name: string;
	readonly email?: string;
}) => ({
	id: overrides.id,
	name: overrides.name,
	email: overrides.email ?? `${overrides.id}@example.com`,
	avatar: null,
	role: "agent",
	openConversationCount: 0,
});
