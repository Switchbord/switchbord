import type { Conversation } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	applyRealtimeMessageToConversations,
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

describe("mergeConversations preview refresh hardening", () => {
	it("keeps full hydrated thread history when aggregate list refresh carries only a preview", () => {
		const fullThread = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:05:00Z",
			messages: [
				{
					id: "m1",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Customer",
					body: "Oldest",
					createdAt: "2026-05-02T12:00:00Z",
				},
				{
					id: "m2",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Customer",
					body: "Latest",
					createdAt: "2026-05-02T12:05:00Z",
				},
			],
		});
		const previewOnly = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:06:00Z",
			messages: [
				{
					id: "m3",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Customer",
					body: "New preview",
					createdAt: "2026-05-02T12:06:00Z",
				},
			],
		});

		const [merged] = mergeConversations([fullThread], [previewOnly]);

		expect(merged.messages.map((message) => message.id)).toEqual([
			"m1",
			"m2",
			"m3",
		]);
	});
});

describe("realtime message materialization", () => {
	it("immediately appends inbound messages and increments unread off the selected thread", () => {
		const current = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			unreadCount: 1,
		});
		const result = applyRealtimeMessageToConversations({
			conversations: [current],
			conversationId: "thread",
			selectedConversationId: "other",
			message: {
				id: "m-new",
				direction: "inbound",
				deliveryStatus: "delivered",
				authorLabel: "Customer",
				body: "Realtime hello",
				createdAt: "2026-05-02T12:01:00Z",
			},
		});

		expect(result[0].messages.at(-1)?.id).toBe("m-new");
		expect(result[0].unreadCount).toBe(2);
	});

	it("preserves updates to non-last message rendered fields", () => {
		const current = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:02:00Z",
			messages: [
				{
					id: "m1",
					direction: "outbound",
					deliveryStatus: "sent",
					authorLabel: "Operator",
					body: "Image",
					createdAt: "2026-05-02T12:01:00Z",
					media: { type: "image", url: undefined, filename: "room.png" },
				},
				{
					id: "m2",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Customer",
					body: "Later",
					createdAt: "2026-05-02T12:02:00Z",
				},
			],
		});
		const incoming = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:02:00Z",
			messages: [
				{
					id: "m1",
					direction: "outbound",
					deliveryStatus: "delivered",
					authorLabel: "Agent",
					body: "Image",
					createdAt: "2026-05-02T12:01:00Z",
					media: {
						type: "image",
						url: "https://cdn.example.com/room.png",
						filename: "room.png",
					},
				},
			],
		});

		const [merged] = mergeConversations([current], [incoming]);

		expect(merged.messages[0].deliveryStatus).toBe("delivered");
		expect(merged.messages[0].authorLabel).toBe("Agent");
		expect(merged.messages[0].media?.url).toBe(
			"https://cdn.example.com/room.png",
		);
		expect(merged.messages[1].id).toBe("m2");
	});

	it("keeps selected inbound messages read while still materializing them", () => {
		const current = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			unreadCount: 0,
		});
		const result = applyRealtimeMessageToConversations({
			conversations: [current],
			conversationId: "thread",
			selectedConversationId: "thread",
			message: {
				id: "m-new",
				direction: "inbound",
				deliveryStatus: "delivered",
				authorLabel: "Customer",
				body: "Realtime hello",
				createdAt: "2026-05-02T12:01:00Z",
			},
		});

		expect(result[0].messages.at(-1)?.id).toBe("m-new");
		expect(result[0].unreadCount).toBe(0);
	});

	it("updates customer last seen from inbound realtime messages", () => {
		const current = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			contact: {
				...makeConversation({
					id: "thread",
					lastMessageAt: "2026-05-02T12:00:00Z",
				}).contact,
				lastSeenAt: "2026-05-02T11:59:00Z",
			},
		});

		const result = applyRealtimeMessageToConversations({
			conversations: [current],
			conversationId: "thread",
			selectedConversationId: "thread",
			message: {
				id: "m-new",
				direction: "inbound",
				deliveryStatus: "delivered",
				authorLabel: "Customer",
				body: "Realtime hello",
				createdAt: "2026-05-02T12:01:00Z",
			},
		});

		expect(result[0].contact.lastSeenAt).toBe("2026-05-02T12:01:00Z");
	});

	it("does not treat outbound realtime messages as customer last seen", () => {
		const current = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			contact: {
				...makeConversation({
					id: "thread",
					lastMessageAt: "2026-05-02T12:00:00Z",
				}).contact,
				lastSeenAt: "2026-05-02T11:59:00Z",
			},
		});

		const result = applyRealtimeMessageToConversations({
			conversations: [current],
			conversationId: "thread",
			selectedConversationId: "thread",
			message: {
				id: "m-out",
				direction: "outbound",
				deliveryStatus: "sent",
				authorLabel: "Operator",
				body: "Reply",
				createdAt: "2026-05-02T12:01:00Z",
			},
		});

		expect(result[0].contact.lastSeenAt).toBe("2026-05-02T11:59:00Z");
	});

	it("does not clear unread on outbound status-only realtime updates", () => {
		const current = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			unreadCount: 4,
			messages: [
				{
					id: "m-out",
					direction: "outbound",
					deliveryStatus: "sent",
					authorLabel: "Operator",
					body: "Reply",
					createdAt: "2026-05-02T12:01:00Z",
				},
			],
		});
		const result = applyRealtimeMessageToConversations({
			conversations: [current],
			conversationId: "thread",
			selectedConversationId: "thread",
			message: {
				id: "m-out",
				direction: "outbound",
				deliveryStatus: "delivered",
				authorLabel: "Operator",
				body: "Reply",
				createdAt: "2026-05-02T12:01:00Z",
			},
		});

		expect(result[0].unreadCount).toBe(4);
	});

	it("can clear unread for a newly accepted local outbound send", () => {
		const current = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			unreadCount: 4,
		});
		const result = applyRealtimeMessageToConversations({
			conversations: [current],
			conversationId: "thread",
			selectedConversationId: "thread",
			clearUnreadForOutbound: true,
			message: {
				id: "m-out",
				direction: "outbound",
				deliveryStatus: "sent",
				authorLabel: "Operator",
				body: "Reply",
				createdAt: "2026-05-02T12:01:00Z",
			},
		});

		expect(result[0].unreadCount).toBe(0);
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
