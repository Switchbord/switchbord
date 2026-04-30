import type { Conversation, Message } from "@repo/domain";

export interface MsnPopupNotification {
	readonly id: string;
	readonly conversationId: string;
	readonly title: string;
	readonly body: string;
	readonly href: string;
}

export interface InboundNotificationCandidate {
	readonly conversationId: string;
	readonly messageId?: string;
	readonly message?: Pick<Message, "id" | "direction" | "body" | "createdAt">;
	readonly requiresLocalLatestInbound: boolean;
}

const SNIPPET_MAX_LENGTH = 120;

const normalizeText = (value: unknown) =>
	typeof value === "string" ? value.trim() : "";

const normalizeDirection = (value: unknown) =>
	typeof value === "string" ? value.trim().toLowerCase() : "";

const readObject = (value: unknown): Record<string, unknown> | null =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

const readString = (
	record: Record<string, unknown>,
	keys: readonly string[],
): string | null => {
	for (const key of keys) {
		const value = record[key];
		if (typeof value === "string" && value.trim()) {
			return value.trim();
		}
	}
	return null;
};

const readMessageRecord = (payload: Record<string, unknown>) => {
	const record = readObject(payload.new) ?? readObject(payload.message);
	return record ? { ...payload, ...record } : payload;
};

const normalizeRealtimeEventType = (value: unknown) =>
	normalizeText(value).toLowerCase().replace(/_/g, ".");

const isMessageCreateEventType = (eventType: string) =>
	[
		"insert",
		"message.new",
		"message.received",
		"message.inbound.received",
	].includes(eventType);

const readMessageId = (record: Record<string, unknown>) =>
	readString(record, ["messageId", "message_id", "id"]);

const latestMessage = (messages: readonly Message[]): Message | undefined =>
	messages.at(-1);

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

const hasStatusOnlySignal = (record: Record<string, unknown>) => {
	const status = readString(record, [
		"status",
		"deliveryStatus",
		"delivery_status",
		"messageStatus",
		"message_status",
	]);
	return Boolean(status || record.processedStatuses || record.statuses);
};

const toCandidateMessage = (record: Record<string, unknown>) => {
	const id =
		readString(record, ["messageId", "message_id", "id"]) ??
		`realtime:${readString(record, ["createdAt", "created_at"]) ?? Date.now()}`;
	return {
		id,
		direction: "inbound" as const,
		body: readString(record, ["body", "text", "preview", "messageBody"]) ?? "",
		createdAt:
			readString(record, [
				"createdAt",
				"created_at",
				"timestamp",
				"_timestamp",
			]) ?? new Date().toISOString(),
	};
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

export const getInboundNotificationCandidateFromRealtimePayload = (
	payload: Record<string, unknown>,
): InboundNotificationCandidate | null => {
	const messageRecord = readMessageRecord(payload);
	const conversationId = readString(messageRecord, [
		"conversationId",
		"conversation_id",
	]);
	if (!conversationId) return null;

	const eventType = normalizeRealtimeEventType(payload.eventType);
	if (eventType && !isMessageCreateEventType(eventType)) {
		return null;
	}
	const isPostgresInsert = eventType === "insert";

	const direction = normalizeDirection(
		messageRecord.direction ??
			messageRecord.messageDirection ??
			messageRecord.message_direction,
	);
	if (
		direction === "outbound" ||
		direction === "internal" ||
		direction === "system"
	) {
		return null;
	}

	const messageId = readMessageId(messageRecord);

	if (isPostgresInsert) {
		if (direction !== "inbound") return null;
		return {
			conversationId,
			messageId: messageId ?? undefined,
			message: toCandidateMessage(messageRecord),
			requiresLocalLatestInbound: false,
		};
	}

	if (direction === "inbound") {
		return {
			conversationId,
			messageId: messageId ?? undefined,
			message: toCandidateMessage(messageRecord),
			requiresLocalLatestInbound: false,
		};
	}

	if (hasStatusOnlySignal(messageRecord)) {
		return null;
	}
	if (!messageId) return null;

	return {
		conversationId,
		messageId,
		requiresLocalLatestInbound: true,
	};
};

export const buildNotificationConversationForRealtimeCandidate = (
	conversation: Conversation,
	candidate: InboundNotificationCandidate,
): Conversation | null => {
	if (conversation.id !== candidate.conversationId) return null;

	if (candidate.message) {
		const existingMessages = conversation.messages.filter(
			(message) => message.id !== candidate.message?.id,
		);
		return {
			...conversation,
			lastMessageAt: candidate.message.createdAt,
			messages: [
				...existingMessages,
				{
					id: candidate.message.id,
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: conversation.contact.name,
					body: candidate.message.body || "New inbound message",
					createdAt: candidate.message.createdAt,
				},
			],
		};
	}

	if (!candidate.requiresLocalLatestInbound) return conversation;

	const newestMessage = latestMessage(conversation.messages);
	if (newestMessage?.direction !== "inbound") return null;
	if (candidate.messageId && newestMessage.id !== candidate.messageId)
		return null;

	return conversation;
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
