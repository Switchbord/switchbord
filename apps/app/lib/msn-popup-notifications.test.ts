import type { Conversation, Operator } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	buildMsnPopupNotification,
	buildNotificationConversationForRealtimeCandidate,
	canNotifyOperatorForConversation,
	getInboundNotificationCandidateFromRealtimePayload,
} from "./msn-popup-notifications";

const buildOperator = (id: string, name: string): Operator => ({
	id,
	name,
	email: `${id}@example.com`,
	role: "agent",
});

const buildConversation = (
	overrides: Partial<Conversation> = {},
): Conversation =>
	({
		id: "conv-1",
		contact: {
			id: "contact-1",
			externalReferenceId: "wa-1",
			name: "Ari Customer",
			phoneNumber: "+15550100",
			locale: "en",
			subscriberStatus: "subscribed",
			totalOrders: 0,
			lifetimeValue: 0,
			notes: [],
			tags: [],
		},
		subject: "New lead",
		assignmentStatus: "unassigned",
		status: "open",
		queue: "Inbox",
		unreadCount: 1,
		lastMessageAt: "2026-04-30T12:00:00.000Z",
		serviceWindowClosesAt: "2026-04-30T20:00:00.000Z",
		serviceWindowState: "open",
		tags: [],
		notes: [],
		quickActions: [],
		messages: [
			{
				id: "msg-1",
				direction: "inbound",
				deliveryStatus: "delivered",
				authorLabel: "Ari Customer",
				body: "Hey, can someone help me with my order?",
				createdAt: "2026-04-30T12:00:00.000Z",
			},
		],
		...overrides,
	}) as Conversation;

describe("canNotifyOperatorForConversation", () => {
	it("allows pop-ups for unassigned conversations", () => {
		expect(
			canNotifyOperatorForConversation(buildConversation(), "operator-1"),
		).toBe(true);
	});

	it("allows pop-ups for conversations assigned to the logged-in operator", () => {
		expect(
			canNotifyOperatorForConversation(
				buildConversation({
					assignmentStatus: "assigned",
					assignees: [buildOperator("operator-1", "Mina")],
				}),
				"operator-1",
			),
		).toBe(true);
	});

	it("blocks pop-ups for conversations assigned to another operator", () => {
		expect(
			canNotifyOperatorForConversation(
				buildConversation({
					assignmentStatus: "assigned",
					assignees: [buildOperator("operator-2", "Nadia")],
					assignee: buildOperator("operator-2", "Nadia"),
				}),
				"operator-1",
			),
		).toBe(false);
	});

	it("blocks escalated conversations without a matching operator assignment", () => {
		expect(
			canNotifyOperatorForConversation(
				buildConversation({ assignmentStatus: "escalated" }),
				"operator-1",
			),
		).toBe(false);
	});

	it("blocks assigned conversations when the logged-in operator is unknown", () => {
		expect(
			canNotifyOperatorForConversation(
				buildConversation({
					assignmentStatus: "assigned",
					assignee: buildOperator("operator-2", "Nadia"),
				}),
				null,
			),
		).toBe(false);
	});
});

describe("buildMsnPopupNotification", () => {
	it("uses contact name, latest inbound text, and an open inbox URL", () => {
		expect(buildMsnPopupNotification(buildConversation())).toEqual({
			id: "conv-1:msg-1",
			conversationId: "conv-1",
			title: "Ari Customer",
			body: "Hey, can someone help me with my order?",
			href: "/inbox?conversation=conv-1",
		});
	});
});

describe("getInboundNotificationCandidateFromRealtimePayload", () => {
	it("accepts postgres_changes INSERT payloads with inbound message records", () => {
		expect(
			getInboundNotificationCandidateFromRealtimePayload({
				eventType: "INSERT",
				new: {
					id: "msg-db-1",
					conversation_id: "conv-1",
					direction: "inbound",
					body: "Database insert inbound",
					created_at: "2026-04-30T12:01:00.000Z",
				},
			}),
		).toEqual({
			conversationId: "conv-1",
			messageId: "msg-db-1",
			message: {
				id: "msg-db-1",
				direction: "inbound",
				body: "Database insert inbound",
				createdAt: "2026-04-30T12:01:00.000Z",
			},
			requiresLocalLatestInbound: false,
		});
	});

	it("accepts broadcast message_new payloads with explicit inbound direction", () => {
		expect(
			getInboundNotificationCandidateFromRealtimePayload({
				conversationId: "conv-1",
				messageId: "msg-bc-1",
				direction: "inbound",
				body: "Broadcast inbound",
				createdAt: "2026-04-30T12:02:00.000Z",
			}),
		).toEqual({
			conversationId: "conv-1",
			messageId: "msg-bc-1",
			message: {
				id: "msg-bc-1",
				direction: "inbound",
				body: "Broadcast inbound",
				createdAt: "2026-04-30T12:02:00.000Z",
			},
			requiresLocalLatestInbound: false,
		});
	});

	it("accepts snake_case broadcast message_received payloads with explicit inbound direction", () => {
		expect(
			getInboundNotificationCandidateFromRealtimePayload({
				conversation_id: "conv-1",
				message_id: "msg-bc-2",
				direction: "inbound",
				body: "Legacy inbound",
				created_at: "2026-04-30T12:03:00.000Z",
			}),
		).toEqual({
			conversationId: "conv-1",
			messageId: "msg-bc-2",
			message: {
				id: "msg-bc-2",
				direction: "inbound",
				body: "Legacy inbound",
				createdAt: "2026-04-30T12:03:00.000Z",
			},
			requiresLocalLatestInbound: false,
		});
	});

	it("accepts nested broadcast message.new payloads with explicit inbound direction", () => {
		expect(
			getInboundNotificationCandidateFromRealtimePayload({
				eventType: "message.new",
				message: {
					conversationId: "conv-1",
					messageId: "msg-nested-1",
					direction: "inbound",
					body: "Nested inbound",
					createdAt: "2026-04-30T12:04:00.000Z",
				},
			}),
		).toEqual({
			conversationId: "conv-1",
			messageId: "msg-nested-1",
			message: {
				id: "msg-nested-1",
				direction: "inbound",
				body: "Nested inbound",
				createdAt: "2026-04-30T12:04:00.000Z",
			},
			requiresLocalLatestInbound: false,
		});
	});

	it("allows generic message_received hints with a message id to be checked against local latest message data", () => {
		expect(
			getInboundNotificationCandidateFromRealtimePayload({
				conversationId: "conv-1",
				messageId: "msg-local-latest",
			}),
		).toEqual({
			conversationId: "conv-1",
			messageId: "msg-local-latest",
			requiresLocalLatestInbound: true,
		});
	});

	it("blocks generic broadcast hints without enough message identity", () => {
		expect(
			getInboundNotificationCandidateFromRealtimePayload({
				conversationId: "conv-1",
				webhookEventId: "webhook-1",
				processedMessages: 1,
			}),
		).toBeNull();
	});

	it("blocks outbound and status-only payloads", () => {
		expect(
			getInboundNotificationCandidateFromRealtimePayload({
				conversationId: "conv-1",
				messageId: "msg-out",
				direction: "outbound",
				body: "Outbound reply",
			}),
		).toBeNull();
		expect(
			getInboundNotificationCandidateFromRealtimePayload({
				conversationId: "conv-1",
				messageId: "msg-status",
				status: "delivered",
			}),
		).toBeNull();
	});
});

describe("buildNotificationConversationForRealtimeCandidate", () => {
	it("adds an explicit inbound candidate to local conversation data", () => {
		const conversation = buildConversation({
			messages: [
				{
					id: "msg-out-1",
					direction: "outbound",
					deliveryStatus: "sent",
					authorLabel: "Mina",
					body: "I can help.",
					createdAt: "2026-04-30T12:01:00.000Z",
				},
			],
		});

		const notificationConversation =
			buildNotificationConversationForRealtimeCandidate(conversation, {
				conversationId: "conv-1",
				message: {
					id: "msg-in-2",
					direction: "inbound",
					body: "I still need help.",
					createdAt: "2026-04-30T12:05:00.000Z",
				},
				requiresLocalLatestInbound: false,
			});

		expect(notificationConversation).not.toBeNull();
		expect(
			buildMsnPopupNotification(notificationConversation as Conversation),
		).toMatchObject({
			id: "conv-1:msg-in-2",
			body: "I still need help.",
		});
	});

	it("uses local latest message data for generic hints only when it is inbound", () => {
		const inboundLatest = buildConversation({
			messages: [
				{
					id: "msg-out-1",
					direction: "outbound",
					deliveryStatus: "sent",
					authorLabel: "Mina",
					body: "Checking now.",
					createdAt: "2026-04-30T12:01:00.000Z",
				},
				{
					id: "msg-in-2",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Ari Customer",
					body: "Thanks!",
					createdAt: "2026-04-30T12:06:00.000Z",
				},
			],
		});
		const outboundLatest = buildConversation({
			messages: [
				{
					id: "msg-in-1",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Ari Customer",
					body: "Hello",
					createdAt: "2026-04-30T12:00:00.000Z",
				},
				{
					id: "msg-out-2",
					direction: "outbound",
					deliveryStatus: "sent",
					authorLabel: "Mina",
					body: "Hi Ari.",
					createdAt: "2026-04-30T12:07:00.000Z",
				},
			],
		});
		const candidate = {
			conversationId: "conv-1",
			requiresLocalLatestInbound: true,
		} as const;

		expect(
			buildNotificationConversationForRealtimeCandidate(
				inboundLatest,
				candidate,
			),
		).toBe(inboundLatest);
		expect(
			buildNotificationConversationForRealtimeCandidate(
				outboundLatest,
				candidate,
			),
		).toBeNull();
	});
});
