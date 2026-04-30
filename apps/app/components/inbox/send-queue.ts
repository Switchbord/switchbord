import type { Message } from "@repo/domain";

export type PendingSendPayload = {
	readonly body: string;
	readonly sendMode: "freeform" | "template";
	readonly clientMessageId: string;
	readonly templateName?: string;
	readonly templateLocale?: string;
	readonly templateComponents?: readonly import("@repo/whatsapp").TemplateComponent[];
};

export type PendingSendRequest = {
	readonly conversationId: string;
	readonly localMessageId: string;
	readonly message: Message;
	readonly payload: PendingSendPayload;
};

export const hasClientMessageId = (message: Message, clientMessageId: string) =>
	message.id === clientMessageId ||
	message.meta?.clientMessageId === clientMessageId ||
	message.meta?.client_message_id === clientMessageId;

export const replaceLocalMessageByClientId = (
	messages: readonly Message[],
	localMessageId: string,
	serverMessage: Message,
): Message[] => {
	let replaced = false;
	const next = messages.flatMap((message) => {
		if (message.id === serverMessage.id) return [];
		if (
			message.id !== localMessageId &&
			!hasClientMessageId(serverMessage, message.id) &&
			!hasClientMessageId(message, localMessageId)
		) {
			return [message];
		}
		replaced = true;
		return [serverMessage];
	});
	return replaced ? next : [...next, serverMessage];
};

export type PendingSendError = {
	readonly request: PendingSendRequest;
	readonly message: string;
};

export const createLocalMessageId = (): string =>
	`local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export const buildOptimisticMessage = ({
	body,
	sendMode,
	templateName,
	localMessageId = createLocalMessageId(),
	createdAt = new Date().toISOString(),
}: {
	readonly body: string;
	readonly sendMode: "freeform" | "template";
	readonly templateName?: string;
	readonly localMessageId?: string;
	readonly createdAt?: string;
}): Message => ({
	id: localMessageId,
	direction: "outbound",
	deliveryStatus: "queued",
	sendMode,
	authorLabel: "Operator",
	body,
	createdAt,
	templateName,
});

export const markPendingSendAccepted = <
	TConversation extends { messages: readonly Message[] },
>(
	conversation: TConversation,
	request: Pick<PendingSendRequest, "localMessageId">,
	serverMessage: Message,
): TConversation => ({
	...conversation,
	lastMessageAt: serverMessage.createdAt,
	messages: replaceLocalMessageByClientId(
		conversation.messages,
		request.localMessageId,
		serverMessage,
	),
});

export const markPendingSendFailed = <
	TConversation extends { messages: readonly Message[] },
>(
	conversation: TConversation,
	localMessageId: string,
): TConversation => ({
	...conversation,
	messages: conversation.messages.map((message) =>
		message.id === localMessageId
			? { ...message, deliveryStatus: "failed" as const }
			: message,
	),
});

export const sendPendingMessage = async (
	request: PendingSendRequest,
): Promise<Message> => {
	const response = await fetch(
		`/api/inbox/conversations/${request.conversationId}/messages`,
		{
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(request.payload),
		},
	);

	if (!response.ok) {
		const errorData = (await response.json().catch(() => ({}))) as {
			error?: string;
			reason?: string;
			hint?: string;
		};
		throw new Error(
			errorData.hint ??
				errorData.reason ??
				errorData.error ??
				`Request failed with status ${response.status}`,
		);
	}

	const body = (await response.json()) as { readonly message?: Message };
	return body.message ?? request.message;
};

export const countPendingSendsForConversation = (
	queue: readonly Pick<PendingSendRequest, "conversationId">[],
	conversationId: string,
): number =>
	queue.filter((request) => request.conversationId === conversationId).length;
