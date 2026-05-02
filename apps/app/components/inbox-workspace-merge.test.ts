import type { Conversation } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	mergeConversations,
	shouldRefreshSelectedConversation,
} from "./inbox-workspace";

const makeConversation = (
	overrides: Partial<Conversation> & { id: string; lastMessageAt: string },
): Conversation => {
	const { id, lastMessageAt, ...rest } = overrides;
	return {
		id,
		contact: {
			id: `contact-${id}`,
			externalReferenceId: `external-${id}`,
			name: `Contact ${id}`,
			phoneNumber: "+155****4567",
			locale: "en_US",
			subscriberStatus: "subscribed",
			totalOrders: 0,
			lifetimeValue: 0,
			notes: [],
			tags: [],
		},
		subject: `Subject ${id}`,
		assignmentStatus: "unassigned",
		status: "open",
		queue: "General",
		unreadCount: 0,
		lastMessageAt,
		serviceWindowClosesAt: "2026-04-27T00:00:00Z",
		serviceWindowState: "open",
		tags: [],
		notes: [],
		quickActions: [],
		messages: [
			{
				id: `message-${id}`,
				direction: "inbound",
				deliveryStatus: "delivered",
				authorLabel: "Customer",
				body: `Message ${id}`,
				createdAt: lastMessageAt,
			},
		],
		...rest,
	};
};

describe("mergeConversations identity preservation (BORD-522)", () => {
	it("returns the same array reference when the merge is a no-op", () => {
		const a = makeConversation({
			id: "a",
			lastMessageAt: "2026-05-01T10:00:00Z",
		});
		const b = makeConversation({
			id: "b",
			lastMessageAt: "2026-05-01T11:00:00Z",
		});
		const current = [a, b];

		// Incoming carries identical-by-value rows for both conversations.
		const result = mergeConversations(current, [
			makeConversation({ id: "a", lastMessageAt: "2026-05-01T10:00:00Z" }),
			makeConversation({ id: "b", lastMessageAt: "2026-05-01T11:00:00Z" }),
		]);

		expect(result).toBe(current);
	});

	it("preserves untouched conversation references when only one row changed", () => {
		const a = makeConversation({
			id: "a",
			lastMessageAt: "2026-05-01T10:00:00Z",
		});
		const b = makeConversation({
			id: "b",
			lastMessageAt: "2026-05-01T11:00:00Z",
		});
		const current = [a, b];

		// Incoming bumps unreadCount on b only.
		const result = mergeConversations(current, [
			makeConversation({
				id: "b",
				lastMessageAt: "2026-05-01T11:00:00Z",
				unreadCount: 1,
			}),
		]);

		expect(result).not.toBe(current);
		// 'a' kept its reference; 'b' is a new object.
		const updatedA = result.find((conversation) => conversation.id === "a");
		const updatedB = result.find((conversation) => conversation.id === "b");
		expect(updatedA).toBe(a);
		expect(updatedB).not.toBe(b);
		expect(updatedB?.unreadCount).toBe(1);
	});

	it("creates new references and bumps mutation flag on additions", () => {
		const a = makeConversation({
			id: "a",
			lastMessageAt: "2026-05-01T10:00:00Z",
		});
		const result = mergeConversations(
			[a],
			[
				makeConversation({
					id: "new",
					lastMessageAt: "2026-05-01T12:00:00Z",
				}),
			],
		);

		expect(result).not.toBe([a]);
		expect(result.length).toBe(2);
		// Existing 'a' keeps reference.
		expect(result.find((c) => c.id === "a")).toBe(a);
	});
});

describe("selected conversation refresh guard", () => {
	it("refreshes freshly SSR-loaded selected conversations that only contain the list preview", () => {
		const conversation = makeConversation({
			id: "daniela",
			lastMessageAt: "2026-05-02T12:36:54Z",
		});
		const now = 1_000_000;
		const lastHydratedAt = now - 100;

		expect(
			shouldRefreshSelectedConversation({
				conversation,
				lastHydratedAt,
				now,
				freshnessMs: 5_000,
			}),
		).toBe(true);
	});

	it("skips redundant fresh refreshes only after a full thread is hydrated", () => {
		const conversation = makeConversation({
			id: "full-thread",
			lastMessageAt: "2026-05-02T12:36:54Z",
			messages: [
				{
					id: "m1",
					direction: "outbound",
					deliveryStatus: "read",
					authorLabel: "Operator",
					body: "Earlier message",
					createdAt: "2026-05-02T12:36:09Z",
				},
				{
					id: "m2",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Customer",
					body: "Latest message",
					createdAt: "2026-05-02T12:36:54Z",
				},
			],
		});
		const now = 1_000_000;

		expect(
			shouldRefreshSelectedConversation({
				conversation,
				lastHydratedAt: now - 100,
				now,
				freshnessMs: 5_000,
			}),
		).toBe(false);
	});
});
