import type { Conversation, Operator } from "@repo/domain";
import { describe, expect, it } from "vitest";
import {
	buildMsnPopupNotification,
	canNotifyOperatorForConversation,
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
