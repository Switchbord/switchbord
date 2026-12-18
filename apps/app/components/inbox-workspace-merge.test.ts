import type { Conversation } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	applyBroadRefreshPreservation,
	applyRealtimeMessageToConversations,
	applyRealtimeStatusToConversations,
	buildMessageFromRealtimeRecord,
	mergeConversations,
	resolveSelectedThreadMessages,
	shouldRefreshSelectedConversation,
	shouldRequestSelectedConversationDetail,
} from "./inbox-workspace";
import { dropMessagesBefore } from "./inbox-workspace-helpers";

const makeConversation = (
	overrides: Partial<Conversation> & { id: string; lastMessageAt: string },
): Conversation => {
	const { id, lastMessageAt, ...rest } = overrides;
	return {
		id,
		channel: { id: "channel-1", provider: "meta_whatsapp_cloud" },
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

	it("never regresses a hydrated thread to fewer messages", () => {
		const fullThread = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:05:00Z",
			messages: [
				{
					id: "m1",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Customer",
					body: "First",
					createdAt: "2026-05-02T12:00:00Z",
				},
				{
					id: "m2",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Customer",
					body: "Second",
					createdAt: "2026-05-02T12:03:00Z",
				},
				{
					id: "m3",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Customer",
					body: "Third",
					createdAt: "2026-05-02T12:05:00Z",
				},
			],
		});
		// Simulate stale server response that only has 1 message
		const stalePreview = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:05:00Z",
			messages: [
				{
					id: "m3",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Customer",
					body: "Third",
					createdAt: "2026-05-02T12:05:00Z",
				},
			],
		});
		const [merged] = mergeConversations([fullThread], [stalePreview]);
		expect(merged.messages.length).toBeGreaterThanOrEqual(3);
		expect(merged.messages.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
	});
});

describe("selected thread message source", () => {
	it("merges warm cache rows with newer React/realtime rows so cache cannot hide the latest message", () => {
		const cached = [
			{
				id: "m1",
				direction: "inbound" as const,
				deliveryStatus: "delivered" as const,
				authorLabel: "Customer",
				body: "Cached old",
				createdAt: "2026-05-02T12:00:00Z",
			},
		];
		const local = [
			...cached,
			{
				id: "m2",
				direction: "inbound" as const,
				deliveryStatus: "delivered" as const,
				authorLabel: "Customer",
				body: "Realtime latest",
				createdAt: "2026-05-02T12:01:00Z",
			},
		];

		expect(
			resolveSelectedThreadMessages({
				cacheEnabled: true,
				liveQueryEnabled: false,
				liveConversationId: "thread",
				selectedConversationId: "thread",
				liveMessages: cached,
				selectedMessages: local,
			}).map((message) => message.id),
		).toEqual(["m1", "m2"]);
	});

	it("keeps optimistic outbound rows visible even when a warm cache exists", () => {
		const cached = [
			{
				id: "m1",
				direction: "inbound" as const,
				deliveryStatus: "delivered" as const,
				authorLabel: "Customer",
				body: "Cached old",
				createdAt: "2026-05-02T12:00:00Z",
			},
		];
		const optimistic = {
			id: "local-send-1",
			direction: "outbound" as const,
			deliveryStatus: "queued" as const,
			authorLabel: "Operator",
			body: "Queued reply",
			createdAt: "2026-05-02T12:02:00Z",
		};

		expect(
			resolveSelectedThreadMessages({
				cacheEnabled: true,
				liveQueryEnabled: false,
				liveConversationId: "thread",
				selectedConversationId: "thread",
				liveMessages: cached,
				selectedMessages: [...cached, optimistic],
			}).map((message) => message.id),
		).toEqual(["m1", "local-send-1"]);
	});

	it("ignores live cache rows when they belong to the previously selected conversation", () => {
		const previousCache = [
			{
				id: "conv-a-message",
				direction: "inbound" as const,
				deliveryStatus: "delivered" as const,
				authorLabel: "Customer",
				body: "Wrong conversation",
				createdAt: "2026-05-02T12:00:00Z",
			},
		];
		const selectedPreview = [
			{
				id: "conv-b-preview",
				direction: "inbound" as const,
				deliveryStatus: "delivered" as const,
				authorLabel: "Customer",
				body: "Right conversation",
				createdAt: "2026-05-02T12:03:00Z",
			},
		];

		expect(
			resolveSelectedThreadMessages({
				cacheEnabled: true,
				liveQueryEnabled: false,
				liveConversationId: "conv-a",
				selectedConversationId: "conv-b",
				liveMessages: previousCache,
				selectedMessages: selectedPreview,
			}).map((message) => message.id),
		).toEqual(["conv-b-preview"]);
	});
});

describe("realtime message materialization", () => {
	it("builds persistent AI-authored metadata from outbound realtime sourceDraftId", () => {
		const message = buildMessageFromRealtimeRecord({
			id: "msg-ai",
			direction: "outbound",
			status: "sent",
			authorLabel: "GB Agent",
			body: "Auto reply",
			createdAt: "2026-07-04T12:00:00.000Z",
			sourceDraftId: "draft-1",
		});

		expect(message?.meta).toMatchObject({
			sourceDraftId: "draft-1",
			aiGenerated: true,
		});
	});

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

	it("preserves Flow response metadata hydration for an existing message", () => {
		const current = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:02:00Z",
			messages: [
				{
					id: "m-flow",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Customer",
					body: "Sent",
					createdAt: "2026-05-02T12:02:00Z",
					meta: { replyKind: "interactive_flow" },
				},
			],
		});
		const incoming = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:02:00Z",
			messages: [
				{
					id: "m-flow",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Customer",
					body: "Sent",
					createdAt: "2026-05-02T12:02:00Z",
					meta: {
						replyKind: "interactive_flow",
						flowResponseRedacted: { party: "2 adulti" },
					},
				},
			],
		});

		const result = mergeConversations([current], [incoming]);
		const [merged] = result;

		expect(result).not.toBe(current);
		expect(merged).not.toBe(current);
		expect(merged.messages[0].meta?.flowResponseRedacted).toEqual({
			party: "2 adulti",
		});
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

describe("scoped realtime broadcast payloads", () => {
	it("materializes scoped outbound status updates without clearing unread", () => {
		const current = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			unreadCount: 3,
			messages: [
				{
					id: "m-out",
					direction: "outbound",
					deliveryStatus: "queued",
					authorLabel: "Operator",
					body: "Reply",
					createdAt: "2026-05-02T12:01:00Z",
				},
			],
		});

		const result = applyRealtimeStatusToConversations({
			conversations: [current],
			selectedConversationId: "thread",
			payload: {
				messageId: "m-out",
				conversationId: "thread",
				status: "accepted",
				providerMessageId: "wamid.out.1",
				updatedAt: "2026-05-02T12:01:30Z",
			},
		});

		expect(result[0]).not.toBe(current);
		expect(result[0].unreadCount).toBe(3);
		expect(result[0].messages[0]).toMatchObject({
			id: "m-out",
			direction: "outbound",
			deliveryStatus: "accepted",
			providerMessageId: "wamid.out.1",
		});
		expect(result[0].messages[0].createdAt).toBe("2026-05-02T12:01:00Z");
	});

	it("supports snake_case scoped status payloads", () => {
		const current = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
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

		const result = applyRealtimeStatusToConversations({
			conversations: [current],
			selectedConversationId: null,
			payload: {
				message_id: "m-out",
				conversation_id: "thread",
				delivery_status: "delivered",
				provider_message_id: "wamid.out.2",
				updated_at: "2026-05-02T12:02:00Z",
			},
		});

		expect(result[0].messages[0].deliveryStatus).toBe("delivered");
		expect(result[0].messages[0].providerMessageId).toBe("wamid.out.2");
	});

	it("builds inbound messages from scoped broadcast payloads with camelCase fields", () => {
		const conversation = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
		});
		const message = buildMessageFromRealtimeRecord(
			{
				messageId: "inbound-1",
				conversationId: "thread",
				direction: "inbound",
				body: "Scoped hello",
				createdAt: "2026-05-02T12:03:00Z",
				providerMessageId: "wamid.in.1",
			},
			conversation,
		);

		expect(message).toMatchObject({
			id: "inbound-1",
			direction: "inbound",
			deliveryStatus: "delivered",
			body: "Scoped hello",
			createdAt: "2026-05-02T12:03:00Z",
			providerMessageId: "wamid.in.1",
		});
	});

	it("builds interactive button/list reply metadata from scoped broadcast payloads", () => {
		const conversation = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
		});
		const message = buildMessageFromRealtimeRecord(
			{
				messageId: "inbound-list-1",
				conversationId: "thread",
				direction: "inbound",
				body: "Family package",
				createdAt: "2026-05-02T12:03:00Z",
				providerMessageId: "wamid.in.list.1",
				replyKind: "interactive_list",
				buttonId: "pkg_family",
				buttonTitle: "Family package",
				buttonDescription: "2 adults + children, seaside resorts",
			},
			conversation,
		);

		expect(message?.meta).toMatchObject({
			replyKind: "interactive_list",
			interactiveReplyId: "pkg_family",
			interactiveReplyTitle: "Family package",
			interactiveReplyDescription: "2 adults + children, seaside resorts",
		});
	});

	it("builds unsupported-message metadata from scoped broadcast payloads", () => {
		const conversation = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
		});
		const message = buildMessageFromRealtimeRecord(
			{
				messageId: "unsupported-1",
				conversationId: "thread",
				direction: "inbound",
				body: "[unsupported] Message type is currently not supported.",
				createdAt: "2026-05-02T12:03:00Z",
				providerMessageId: "wamid.unsupported.1",
				messageType: "unsupported",
				unsupported: {
					type: "video_note",
					code: 131051,
					details: "Message type is currently not supported.",
				},
			},
			conversation,
		);

		expect(message?.meta?.mediaType).toBe("unsupported");
		expect(message?.meta?.unsupported).toEqual({
			type: "video_note",
			code: 131051,
			details: "Message type is currently not supported.",
		});
	});

	it("replaces optimistic outbound messages when scoped broadcasts include client ids", () => {
		const current = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			messages: [
				{
					id: "local-outbound-1",
					direction: "outbound",
					deliveryStatus: "queued",
					authorLabel: "Operator",
					body: "Optimistic hello",
					createdAt: "2026-05-02T12:02:00Z",
					meta: { clientMessageId: "local-outbound-1" },
				},
			],
		});
		const message = buildMessageFromRealtimeRecord(
			{
				message_id: "server-outbound-1",
				conversation_id: "thread",
				direction: "outbound",
				body: "Optimistic hello",
				created_at: "2026-05-02T12:02:01Z",
				provider_message_id: "wamid.out.1",
				client_message_id: "local-outbound-1",
				status: "sent",
			},
			current,
		);

		expect(message?.meta).toMatchObject({
			clientMessageId: "local-outbound-1",
			client_message_id: "local-outbound-1",
		});
		expect(message).not.toBeNull();
		if (!message) return;

		const result = applyRealtimeMessageToConversations({
			conversations: [current],
			conversationId: "thread",
			selectedConversationId: "thread",
			message,
		});

		expect(result[0].messages).toHaveLength(1);
		expect(result[0].messages[0]).toMatchObject({
			id: "server-outbound-1",
			deliveryStatus: "sent",
			providerMessageId: "wamid.out.1",
		});
	});

	it("dedupes inbound scoped broadcasts for unselected conversations", () => {
		const current = makeConversation({
			id: "thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			unreadCount: 1,
		});
		const message = buildMessageFromRealtimeRecord(
			{
				message_id: "inbound-1",
				conversation_id: "thread",
				direction: "inbound",
				body: "Scoped hello",
				created_at: "2026-05-02T12:03:00Z",
				provider_message_id: "wamid.in.1",
			},
			current,
		);

		expect(message).not.toBeNull();
		if (!message) return;

		const once = applyRealtimeMessageToConversations({
			conversations: [current],
			conversationId: "thread",
			selectedConversationId: "other",
			message,
		});
		const twice = applyRealtimeMessageToConversations({
			conversations: once,
			conversationId: "thread",
			selectedConversationId: "other",
			message,
		});

		expect(once[0].messages.map((item) => item.id)).toContain("inbound-1");
		expect(once[0].unreadCount).toBe(2);
		expect(
			twice[0].messages.filter((item) => item.id === "inbound-1"),
		).toHaveLength(1);
		expect(twice[0].unreadCount).toBe(2);
	});
});

describe("BORD-realtime broadcast contract: outbound thick payload", () => {
	// These tests are the consumer-side contract for the payload shape that
	// packages/database/src/impl.ts:appendOutboundMessage / createDraftOutbound-
	// Message emits on the MESSAGE_RECEIVED workspace broadcast channel. If you
	// change the producer payload, change these tests. They exist so that a
	// renamed key on the producer (e.g. dropping `direction`) cannot silently
	// regress the cross-operator "see the message immediately" path that prevents
	// double-answering customers.

	it("appendOutboundMessage thick payload yields a non-null Message that can render in the UI", () => {
		const conversation = makeConversation({
			id: "conv-thick",
			lastMessageAt: "2026-05-19T16:00:00Z",
		});
		// Mirror the EXACT shape emitted by impl.ts:appendOutboundMessage.
		const broadcastPayload = {
			conversationId: "conv-thick",
			messageId: "msg-thick-1",
			id: "msg-thick-1",
			direction: "outbound",
			body: "Ciao, eccoci a te!",
			createdAt: "2026-05-19T16:00:00.000Z",
			created_at: "2026-05-19T16:00:00.000Z",
			authorLabel: "Maria",
			author_label: "Maria",
			status: "queued",
			sendMode: "freeform",
			send_mode: "freeform",
			templateName: undefined,
			template_name: undefined,
			providerMessageId: undefined,
			provider_message_id: undefined,
			clientMessageId: "client-abc-123",
			client_message_id: "client-abc-123",
		};

		const message = buildMessageFromRealtimeRecord(
			broadcastPayload,
			conversation,
		);

		// Without `direction`, this is the function that returns null and the
		// optimistic UI silently no-ops — which was the original double-answer
		// bug. Assert the full reconstructed Message so a future regression
		// (e.g. renaming `direction` to `dir`) is caught immediately.
		expect(message).not.toBeNull();
		expect(message).toMatchObject({
			id: "msg-thick-1",
			direction: "outbound",
			deliveryStatus: "queued",
			sendMode: "freeform",
			authorLabel: "Maria",
			body: "Ciao, eccoci a te!",
			createdAt: "2026-05-19T16:00:00.000Z",
		});
		expect(message?.meta?.clientMessageId).toBe("client-abc-123");
	});

	it("createDraftOutboundMessage thick payload also yields a non-null Message", () => {
		const conversation = makeConversation({
			id: "conv-draft",
			lastMessageAt: "2026-05-19T16:01:00Z",
		});
		const broadcastPayload = {
			conversationId: "conv-draft",
			messageId: "msg-draft-1",
			id: "msg-draft-1",
			direction: "outbound",
			body: "Draft preview",
			createdAt: "2026-05-19T16:01:00.000Z",
			created_at: "2026-05-19T16:01:00.000Z",
			authorLabel: "Maria",
			author_label: "Maria",
			status: "queued",
			sendMode: "freeform",
			send_mode: "freeform",
			templateName: undefined,
			template_name: undefined,
			providerMessageId: undefined,
			provider_message_id: undefined,
			clientMessageId: "client-draft-1",
			client_message_id: "client-draft-1",
		};

		const message = buildMessageFromRealtimeRecord(
			broadcastPayload,
			conversation,
		);

		expect(message).not.toBeNull();
		expect(message?.direction).toBe("outbound");
		expect(message?.body).toBe("Draft preview");
	});

	it("template-send thick payload preserves templateName for template-bubble rendering", () => {
		const conversation = makeConversation({
			id: "conv-tpl",
			lastMessageAt: "2026-05-19T16:02:00Z",
		});
		const broadcastPayload = {
			conversationId: "conv-tpl",
			messageId: "msg-tpl-1",
			id: "msg-tpl-1",
			direction: "outbound",
			body: "",
			createdAt: "2026-05-19T16:02:00.000Z",
			created_at: "2026-05-19T16:02:00.000Z",
			authorLabel: "Maria",
			author_label: "Maria",
			status: "queued",
			sendMode: "template",
			send_mode: "template",
			templateName: "gbv_estate5_loyalty_a_v1",
			template_name: "gbv_estate5_loyalty_a_v1",
		};

		const message = buildMessageFromRealtimeRecord(
			broadcastPayload,
			conversation,
		);

		expect(message).not.toBeNull();
		expect(message?.sendMode).toBe("template");
		expect(message?.templateName).toBe("gbv_estate5_loyalty_a_v1");
	});

	it("null-message fallback payload (messageId: null) safely returns null without throwing", () => {
		// This mirrors the impl.ts:appendOutboundMessage else-branch where the
		// underlying DB returned no row (e.g. conversation deleted mid-send).
		const conversation = makeConversation({
			id: "conv-null",
			lastMessageAt: "2026-05-19T16:03:00Z",
		});
		const broadcastPayload = {
			conversationId: "conv-null",
			messageId: null,
		};

		// Should NOT throw; should return null (no id → no usable message).
		expect(() =>
			buildMessageFromRealtimeRecord(
				broadcastPayload as Parameters<
					typeof buildMessageFromRealtimeRecord
				>[0],
				conversation,
			),
		).not.toThrow();
		const message = buildMessageFromRealtimeRecord(
			broadcastPayload as Parameters<typeof buildMessageFromRealtimeRecord>[0],
			conversation,
		);
		expect(message).toBeNull();
	});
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

describe("mergeConversations macro label identity", () => {
	it("updates the row identity when campaign macro context changes", () => {
		const current = makeConversation({
			id: "macro-thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
		});
		const incoming = makeConversation({
			id: "macro-thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			campaign: { id: "campaign-1", name: "Campaign" },
		});

		const [merged] = mergeConversations([current], [incoming]);

		expect(merged).not.toBe(current);
		expect(merged.campaign?.id).toBe("campaign-1");
	});

	it("updates the row identity when canonical label tags change", () => {
		const current = makeConversation({
			id: "tag-thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
		});
		const incoming = makeConversation({
			id: "tag-thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			tags: [{ id: "review", label: "Review", tone: "neutral" }],
		});

		const [merged] = mergeConversations([current], [incoming]);

		expect(merged).not.toBe(current);
		expect(merged.tags.map((tag) => tag.label)).toEqual(["Review"]);
	});
});

describe("mergeConversations preserves hydrated clientContext on list refresh", () => {
	const hydratedContext = {
		campaignId: "campaign-1",
		campaignRecipientId: "recipient-1",
		contactId: "contact-1",
		provider: "travio" as const,
		practices: [
			{
				travioPraticaId: "1066600",
				travioUrl: "https://new.travio.it/pratiche/detail/1066600",
			},
		],
		source: "identity_resolution" as const,
		snapshotAt: "2026-05-16T09:00:00.000Z",
	};

	it("keeps hydrated clientContext when incoming list payload omits the field (undefined)", () => {
		const current = makeConversation({
			id: "ctx-thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			clientContext: hydratedContext,
		});
		// Simulate the list-path payload by omitting clientContext entirely.
		const incomingList = makeConversation({
			id: "ctx-thread",
			lastMessageAt: "2026-05-02T13:00:00Z",
		});

		const [merged] = mergeConversations([current], [incomingList]);

		expect(merged.clientContext).toEqual(hydratedContext);
		expect(merged.lastMessageAt).toBe("2026-05-02T13:00:00Z");
	});

	it("clears clientContext when direct hydration returns an explicit null (authoritative server-side delete)", () => {
		const current = makeConversation({
			id: "ctx-thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			clientContext: hydratedContext,
		});
		const incomingDirectHydration = makeConversation({
			id: "ctx-thread",
			lastMessageAt: "2026-05-02T13:00:00Z",
			clientContext: null,
		});

		const [merged] = mergeConversations([current], [incomingDirectHydration]);

		expect(merged.clientContext).toBeNull();
	});

	it("accepts fresh clientContext from a direct hydration payload", () => {
		const current = makeConversation({
			id: "ctx-thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			clientContext: hydratedContext,
		});
		const refreshedContext = {
			...hydratedContext,
			snapshotAt: "2026-05-16T12:00:00.000Z",
			practices: [
				...hydratedContext.practices,
				{
					travioPraticaId: "1066601",
					travioUrl: "https://new.travio.it/pratiche/detail/1066601",
				},
			],
		};
		const incomingHydrated = makeConversation({
			id: "ctx-thread",
			lastMessageAt: "2026-05-02T13:00:00Z",
			clientContext: refreshedContext,
		});

		const [merged] = mergeConversations([current], [incomingHydrated]);

		expect(merged.clientContext).toEqual(refreshedContext);
	});

	it("does not invent clientContext when current is null and incoming list omits it", () => {
		const current = makeConversation({
			id: "ctx-thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
			clientContext: null,
		});
		// List-path payload omits the field entirely.
		const incoming = makeConversation({
			id: "ctx-thread",
			lastMessageAt: "2026-05-02T12:00:00Z",
		});

		const [merged] = mergeConversations([current], [incoming]);

		// Preserved current null — no fake clientContext was introduced.
		expect(merged.clientContext).toBeNull();
	});
});

describe("active flag cache preservation", () => {
	const activeFlags = [
		{
			id: "flag-instance-1",
			ruleId: "rule-1",
			matchText: "refund",
			color: "amber" as const,
			behavior: "send_to_top" as const,
			activatedAt: "2026-07-10T10:00:00Z",
		},
	];

	it("keeps active flags when an older cache or envelope payload omits the field", () => {
		const current = makeConversation({
			id: "flagged-thread",
			lastMessageAt: "2026-07-10T10:00:00Z",
			activeFlags,
		});
		const staleIncoming = makeConversation({
			id: "flagged-thread",
			lastMessageAt: "2026-07-10T10:01:00Z",
		});

		const [merged] = mergeConversations([current], [staleIncoming]);
		expect(merged.activeFlags).toEqual(activeFlags);
	});

	it("accepts an explicit empty flag list from Unflag as authoritative", () => {
		const current = makeConversation({
			id: "flagged-thread",
			lastMessageAt: "2026-07-10T10:00:00Z",
			activeFlags,
		});
		const unflagged = makeConversation({
			id: "flagged-thread",
			lastMessageAt: "2026-07-10T10:01:00Z",
			activeFlags: [],
		});

		const [merged] = mergeConversations([current], [unflagged]);
		expect(merged.activeFlags).toEqual([]);
	});

	it("keeps active flags during a broad refresh when an old list cache omits them", () => {
		const current = makeConversation({
			id: "flagged-thread",
			lastMessageAt: "2026-07-10T10:00:00Z",
			activeFlags,
		});
		const staleBroadRow = makeConversation({
			id: "flagged-thread",
			lastMessageAt: "2026-07-10T10:01:00Z",
		});

		const [merged] = applyBroadRefreshPreservation([current], [staleBroadRow]);
		expect(merged.activeFlags).toEqual(activeFlags);
	});
});

describe("mergeConversations robot pause stickiness (BORD-998)", () => {
	it("does not wipe local infinity pause with a stale null envelope", () => {
		const current = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:00:00Z",
			robotPausedUntil: "infinity",
		});
		const staleEnvelope = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:01:00Z",
			robotPausedUntil: null,
		});

		const [merged] = mergeConversations([current], [staleEnvelope]);
		expect(merged.robotPausedUntil).toBe("infinity");
	});

	it("keeps local infinity when incoming omits robotPausedUntil", () => {
		const current = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:00:00Z",
			robotPausedUntil: "infinity",
		});
		const omittedBase = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:01:00Z",
		});
		const { robotPausedUntil: _omit, ...rest } = omittedBase as Conversation & {
			robotPausedUntil?: string | null;
		};
		void _omit;
		const [merged] = mergeConversations([current], [rest as Conversation]);
		expect(merged.robotPausedUntil).toBe("infinity");
	});

	it("accepts an authoritative newer timed pause from the server", () => {
		const until = "2099-07-22T12:00:00.000Z";
		const current = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:00:00Z",
			robotPausedUntil: null,
		});
		const incoming = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:01:00Z",
			robotPausedUntil: until,
		});
		const [merged] = mergeConversations([current], [incoming]);
		expect(merged.robotPausedUntil).toBe(until);
	});
});

// BORD-1001: composer auto-pause fires optimistic Full STOP on a KEYSTROKE, not
// only on a deliberate button click, so a broad list refresh started before the
// pause now very often lands after it. mergeConversations was already sticky;
// the broad path was not, and would flip the header back to un-paused while the
// DB row is (or is about to be) paused.
describe("applyBroadRefreshPreservation robot pause stickiness (BORD-1001)", () => {
	it("does not wipe local infinity pause with a stale null broad row", () => {
		const current = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:00:00Z",
			robotPausedUntil: "infinity",
		});
		const staleBroadRow = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:01:00Z",
			robotPausedUntil: null,
		});

		const [merged] = applyBroadRefreshPreservation([current], [staleBroadRow]);
		expect(merged.robotPausedUntil).toBe("infinity");
	});

	it("keeps local infinity when the broad row omits robotPausedUntil", () => {
		const current = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:00:00Z",
			robotPausedUntil: "infinity",
		});
		const omittedBase = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:01:00Z",
		});
		const { robotPausedUntil: _omit, ...rest } = omittedBase as Conversation & {
			robotPausedUntil?: string | null;
		};
		void _omit;
		const [merged] = applyBroadRefreshPreservation(
			[current],
			[rest as Conversation],
		);
		expect(merged.robotPausedUntil).toBe("infinity");
	});

	it("keeps a local timed pause against a stale un-paused broad row", () => {
		const until = "2099-07-22T12:00:00.000Z";
		const current = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:00:00Z",
			robotPausedUntil: until,
		});
		const staleBroadRow = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:01:00Z",
			robotPausedUntil: null,
		});
		const [merged] = applyBroadRefreshPreservation([current], [staleBroadRow]);
		expect(merged.robotPausedUntil).toBe(until);
	});

	it("accepts an authoritative newer pause from the broad refresh", () => {
		const until = "2099-07-22T12:00:00.000Z";
		const current = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:00:00Z",
			robotPausedUntil: null,
		});
		const incoming = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:01:00Z",
			robotPausedUntil: until,
		});
		const [merged] = applyBroadRefreshPreservation([current], [incoming]);
		expect(merged.robotPausedUntil).toBe(until);
	});

	it("allows a genuine server-side UNPAUSE once the local pause has expired", () => {
		// Local pause already lapsed, so it is not "actively paused" and the
		// server's null is authoritative — otherwise an expired pause would be
		// sticky forever and the operator could never see the robot resume.
		const current = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:00:00Z",
			robotPausedUntil: "2020-01-01T00:00:00.000Z",
		});
		const incoming = makeConversation({
			id: "paused-thread",
			lastMessageAt: "2026-07-22T10:01:00Z",
			robotPausedUntil: null,
		});
		const [merged] = applyBroadRefreshPreservation([current], [incoming]);
		expect(merged.robotPausedUntil).toBeNull();
	});
});

describe("selected conversation detail refresh gating", () => {
	it("requests detail hydration for a single selected conversation only", () => {
		expect(
			shouldRequestSelectedConversationDetail({
				requestedConversationIds: ["selected"],
				selectedConversationId: "selected",
			}),
		).toBe(true);
		expect(
			shouldRequestSelectedConversationDetail({
				requestedConversationIds: ["selected", "other"],
				selectedConversationId: "selected",
			}),
		).toBe(false);
		expect(
			shouldRequestSelectedConversationDetail({
				requestedConversationIds: ["other"],
				selectedConversationId: "selected",
			}),
		).toBe(false);
	});
});

describe("applyBroadRefreshPreservation keeps hydrated travel and contact attribute context", () => {
	const contactContextRows = [
		{
			id: "field-ltv",
			key: "LTV",
			label: "LTV",
			value: "1000000",
			fieldType: "number" as const,
			source: "custom_field" as const,
			sortOrder: 1,
		},
	];
	const travelContext = {
		contactId: "contact-1",
		provider: "travio" as const,
		practices: [],
		source: "udb_travel_context" as const,
		snapshotAt: "2026-06-06T09:00:00.000Z",
		travel: {
			version: "gb_travel_context_v1" as const,
			operatorHighlights: ["Famiglia: 2 adulti + 2 bambini (7, 11)"],
			party: { adultsCount: 2, childrenCount: 2, childrenAges: [7, 11] },
		},
	};

	it("preserves the selected thread's clientContext when the broad list refresh omits it (the disappear-after-a-few-seconds bug)", () => {
		const current = makeConversation({
			id: "ctx-thread",
			lastMessageAt: "2026-06-06T12:00:00Z",
			clientContext: travelContext,
			contactContextRows,
			messages: [
				{
					id: "m-1",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Customer",
					body: "Ciao",
					createdAt: "2026-06-06T11:00:00Z",
				},
				{
					id: "m-2",
					direction: "outbound",
					deliveryStatus: "delivered",
					authorLabel: "Operator",
					body: "Buongiorno",
					createdAt: "2026-06-06T11:30:00Z",
				},
			] as Conversation["messages"],
		});
		// listConversationsKeyset row: clientContext omitted (undefined), single
		// preview message — exactly what a realtime/idle/filter broad refresh sends.
		const broadRow = makeConversation({
			id: "ctx-thread",
			lastMessageAt: "2026-06-06T12:05:00Z",
			messages: [
				{
					id: "m-2",
					direction: "outbound",
					deliveryStatus: "delivered",
					authorLabel: "Operator",
					body: "Buongiorno",
					createdAt: "2026-06-06T11:30:00Z",
				},
			] as Conversation["messages"],
		});

		const [merged] = applyBroadRefreshPreservation([current], [broadRow]);

		// Travel and contact attribute context survive the broad refresh...
		expect(merged.clientContext).toEqual(travelContext);
		expect(merged.contactContextRows).toEqual(contactContextRows);
		// ...the richer message history is not regressed to the single preview...
		expect(merged.messages).toHaveLength(2);
		// ...and the fresher list metadata is still applied.
		expect(merged.lastMessageAt).toBe("2026-06-06T12:05:00Z");
	});

	it("does not invent clientContext when the current row never had one", () => {
		const current = makeConversation({
			id: "plain-thread",
			lastMessageAt: "2026-06-06T12:00:00Z",
		});
		const broadRow = makeConversation({
			id: "plain-thread",
			lastMessageAt: "2026-06-06T12:05:00Z",
		});

		const [merged] = applyBroadRefreshPreservation([current], [broadRow]);
		expect(merged.clientContext ?? null).toBeNull();
		expect(merged.contactContextRows ?? null).toBeNull();
	});

	it("returns the refreshed rows verbatim on initial load (no current state)", () => {
		const broadRow = makeConversation({
			id: "ctx-thread",
			lastMessageAt: "2026-06-06T12:05:00Z",
		});
		const result = applyBroadRefreshPreservation([], [broadRow]);
		expect(result).toEqual([broadRow]);
	});
});

describe("applyBroadRefreshPreservation retains keyset-paged-in conversations (BORD-913)", () => {
	// Refreshed page (broad refresh window). Frontier = smallest
	// (lastMessageAt, id) = ("2026-06-06T10:00:00Z", "frontier-row").
	const refreshedPage = () => [
		makeConversation({
			id: "top-row",
			lastMessageAt: "2026-06-06T12:00:00Z",
		}),
		makeConversation({
			id: "frontier-row",
			lastMessageAt: "2026-06-06T10:00:00Z",
		}),
	];

	it("appends paged-in rows older than the frontier after refreshed rows, in their original relative order", () => {
		const pagedInOlder = makeConversation({
			id: "paged-older",
			lastMessageAt: "2026-06-05T09:00:00Z",
		});
		const pagedInOldest = makeConversation({
			id: "paged-oldest",
			lastMessageAt: "2026-06-04T08:00:00Z",
		});
		const current = [
			makeConversation({
				id: "top-row",
				lastMessageAt: "2026-06-06T11:00:00Z",
			}),
			pagedInOlder,
			pagedInOldest,
		];

		const result = applyBroadRefreshPreservation(current, refreshedPage());

		expect(result.map((c) => c.id)).toEqual([
			"top-row",
			"frontier-row",
			"paged-older",
			"paged-oldest",
		]);
		// Appended rows are the current references, untouched.
		expect(result[2]).toBe(pagedInOlder);
		expect(result[3]).toBe(pagedInOldest);
	});

	it("treats a tie on lastMessageAt with a lexicographically smaller id as below the frontier", () => {
		// Same timestamp as the frontier row; id "a-..." < "frontier-row" so the
		// pair sorts strictly below the frontier and must survive.
		const tieBelow = makeConversation({
			id: "a-tie-below",
			lastMessageAt: "2026-06-06T10:00:00Z",
		});
		const result = applyBroadRefreshPreservation([tieBelow], refreshedPage());
		expect(result.map((c) => c.id)).toEqual([
			"top-row",
			"frontier-row",
			"a-tie-below",
		]);
	});

	it("drops a row inside the refresh window (newer than the frontier) that is missing from refreshed", () => {
		// Newer than the frontier, so the server had the chance to return it and
		// chose not to (archived / filtered out) — must stay dropped.
		const insideWindow = makeConversation({
			id: "archived-inside-window",
			lastMessageAt: "2026-06-06T11:30:00Z",
		});
		const result = applyBroadRefreshPreservation(
			[insideWindow],
			refreshedPage(),
		);
		expect(result.map((c) => c.id)).toEqual(["top-row", "frontier-row"]);
	});

	it("dedupes by id: a row present in both refreshed and current appears once, with refreshed (preserved) data", () => {
		const currentDuplicate = makeConversation({
			id: "frontier-row",
			lastMessageAt: "2026-06-06T09:59:00Z",
			unreadCount: 7,
		});
		const pagedIn = makeConversation({
			id: "paged-older",
			lastMessageAt: "2026-06-05T09:00:00Z",
		});
		const result = applyBroadRefreshPreservation(
			[currentDuplicate, pagedIn],
			refreshedPage(),
		);

		expect(result.map((c) => c.id)).toEqual([
			"top-row",
			"frontier-row",
			"paged-older",
		]);
		const frontierRow = result.find((c) => c.id === "frontier-row");
		// Refreshed metadata wins over the stale current copy.
		expect(frontierRow?.lastMessageAt).toBe("2026-06-06T10:00:00Z");
		expect(frontierRow?.unreadCount).toBe(0);
	});

	it("returns current unchanged when the broad refresh yields zero rows", () => {
		// An empty refresh carries no frontier, hence no information about which
		// loaded rows are still valid — it must not wipe paged-in state.
		const current = [
			makeConversation({
				id: "paged-older",
				lastMessageAt: "2026-06-05T09:00:00Z",
			}),
		];
		expect(applyBroadRefreshPreservation(current, [])).toBe(current);
	});

	it("does not resurrect current rows with an empty lastMessageAt", () => {
		// A row without a lastMessageAt never participates in keyset ordering,
		// so it cannot be proven below the frontier — server view wins.
		const noTimestamp = makeConversation({
			id: "no-timestamp",
			lastMessageAt: "",
		});
		const result = applyBroadRefreshPreservation(
			[noTimestamp],
			refreshedPage(),
		);
		expect(result.map((c) => c.id)).toEqual(["top-row", "frontier-row"]);
	});
});

describe("dropMessagesBefore", () => {
	const row = (id: string, createdAt: string) =>
		({ id, createdAt }) as unknown as Parameters<
			typeof dropMessagesBefore
		>[0][number];

	it("drops thread rows older than the window but keeps unsent local rows", () => {
		const rows = [
			row("old", "2026-12-01T09:00:00Z"),
			row("local-1", "2026-12-01T08:00:00Z"),
			row("kept", "2026-12-01T10:00:00Z"),
		];
		expect(
			dropMessagesBefore(rows, "2026-12-01T10:00:00+00:00").map(
				(message) => message.id,
			),
		).toEqual(["local-1", "kept"]);
	});

	it("returns the same array when nothing is dropped", () => {
		const rows = [row("kept", "2026-12-01T10:00:00Z")];
		expect(dropMessagesBefore(rows, "2026-12-01T09:00:00Z")).toBe(rows);
	});
});

describe("needs-a-reply triage in conversation merges", () => {
	const base = makeConversation({
		id: "conv-triage",
		lastMessageAt: "2026-12-18T10:00:00Z",
	});
	const flagged = {
		...base,
		replyTriage: {
			needsReply: true,
			messageId: "m-1",
			messageCreatedAt: "2026-12-18T10:00:00Z",
			reason: "Asks for a price",
			classifiedAt: "2026-12-18T10:00:10Z",
		},
	};

	it("takes a new answer from the server as a changed row", () => {
		const merged = mergeConversations([base], [flagged]);
		expect(merged[0]).not.toBe(base);
		expect(merged[0]?.replyTriage?.needsReply).toBe(true);
	});

	it("keeps the known answer when a payload does not carry the field", () => {
		const withoutField = { ...flagged, replyTriage: undefined };
		const merged = mergeConversations([flagged], [withoutField]);
		expect(merged[0]?.replyTriage?.needsReply).toBe(true);
	});

	it("clears the answer when the server says there is none", () => {
		const merged = mergeConversations(
			[flagged],
			[{ ...flagged, replyTriage: null }],
		);
		expect(merged[0]?.replyTriage).toBeNull();
	});
});
