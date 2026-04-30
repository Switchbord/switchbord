import type { Conversation, Message } from "@repo/domain";

export interface MsnPopupNotification {
	readonly id: string;
	readonly conversationId: string;
	readonly title: string;
	readonly body: string;
	readonly href: string;
}

const SNIPPET_MAX_LENGTH = 120;

const normalizeText = (value: unknown) =>
	typeof value === "string" ? value.trim() : "";

const latestInboundMessage = (
	messages: readonly Message[],
): Message | undefined =>
	[...messages].reverse().find((message) => message.direction === "inbound");

const truncateSnippet = (value: string) => {
	if (value.length <= SNIPPET_MAX_LENGTH) {
		return value;
	}
	return `${value.slice(0, SNIPPET_MAX_LENGTH - 1).trimEnd()}…`;
};

export const canNotifyOperatorForConversation = (
	conversation: Conversation | null | undefined,
	operatorId: string | null | undefined,
) => {
	if (!conversation) return false;
	const assignedOperatorIds = new Set<string>();
	for (const operator of conversation.assignees ?? []) {
		if (operator.id) assignedOperatorIds.add(operator.id);
	}
	if (conversation.assignee?.id) {
		assignedOperatorIds.add(conversation.assignee.id);
	}

	if (assignedOperatorIds.size === 0) {
		return conversation.assignmentStatus === "unassigned";
	}

	return Boolean(operatorId && assignedOperatorIds.has(operatorId));
};

export const buildMsnPopupNotification = (
	conversation: Conversation,
): MsnPopupNotification => {
	const inboundMessage = latestInboundMessage(conversation.messages);
	const contactName =
		normalizeText(conversation.contact.name) ||
		normalizeText(conversation.contact.phoneNumber) ||
		"New WhatsApp message";
	const messageBody = normalizeText(inboundMessage?.body);
	const fallbackBody =
		conversation.assignmentStatus === "unassigned"
			? "New unassigned conversation"
			: "New message in your assigned conversation";

	return {
		id: `${conversation.id}:${inboundMessage?.id ?? conversation.lastMessageAt}`,
		conversationId: conversation.id,
		title: contactName,
		body: truncateSnippet(messageBody || fallbackBody),
		href: `/inbox?conversation=${encodeURIComponent(conversation.id)}`,
	};
};
