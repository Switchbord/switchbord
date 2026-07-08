import type { Message } from "@repo/domain";

export type PendingSendPayload = {
	readonly body: string;
	readonly sendMode: "freeform" | "template" | "media";
	readonly clientMessageId: string;
	readonly templateName?: string;
	readonly templateLocale?: string;
	readonly templateComponents?: readonly import("@repo/whatsapp").TemplateComponent[];
	readonly headerImageUrl?: string;
	readonly mediaUrl?: string;
	readonly mediaType?: "image" | "video" | "document" | "audio";
	readonly mediaCaption?: string;
	readonly mediaFilename?: string;
	// Threaded reply target (provider message id sent to Meta via `context`,
	// local row id kept for audit). Set when the operator sends with a staged
	// reply.
	readonly replyToProviderMessageId?: string;
	readonly replyToMessageId?: string;
};

export type PendingSendRequest = {
	readonly conversationId: string;
	readonly localMessageId: string;
	readonly message: Message;
	readonly payload: PendingSendPayload;
};

// Optimistic accepted-draft bubbles use the local id `local-draft-<draftId>`,
// while the accept RPC stamps the real outbound message with
// `client_message_id = 'draft:<draftId>'` (see migration
// 20260510020000_accept_message_draft_for_dispatch.sql). Derive that server
// form so reconciliation can replace the local bubble — without this the
// optimistic AI/queued bubble is never matched and renders as a permanent
// visual duplicate of the real sent message.
const LOCAL_DRAFT_ID_PREFIX = "local-draft-";

const serverClientMessageIdForLocalId = (
	clientMessageId: string,
): string | null =>
	clientMessageId.startsWith(LOCAL_DRAFT_ID_PREFIX)
		? `draft:${clientMessageId.slice(LOCAL_DRAFT_ID_PREFIX.length)}`
		: null;

export const hasClientMessageId = (
	message: Message,
	clientMessageId: string,
) => {
	if (
		message.id === clientMessageId ||
		message.meta?.clientMessageId === clientMessageId ||
		message.meta?.client_message_id === clientMessageId
	) {
		return true;
	}
	const serverForm = serverClientMessageIdForLocalId(clientMessageId);
	return (
		serverForm !== null &&
		(message.meta?.clientMessageId === serverForm ||
			message.meta?.client_message_id === serverForm)
	);
};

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

const normalizeErrorMessage = (
	message: string | null | undefined,
): string | null => {
	const normalized = message?.trim();
	return normalized ? normalized : null;
};

export const getVisiblePendingSendErrors = ({
	failedSends,
	statusError,
}: {
	readonly failedSends: readonly PendingSendError[];
	readonly statusError: string | null | undefined;
}): {
	readonly failedSends: readonly PendingSendError[];
	readonly statusError: string | null;
} => {
	const normalizedStatusError = normalizeErrorMessage(statusError);
	if (!normalizedStatusError) {
		return { failedSends, statusError: null };
	}

	const duplicatesRetryableError = failedSends.some(
		(failed) => normalizeErrorMessage(failed.message) === normalizedStatusError,
	);

	return {
		failedSends,
		statusError: duplicatesRetryableError ? null : normalizedStatusError,
	};
};

export const createLocalMessageId = (): string =>
	`local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export const buildOptimisticMessage = ({
	body,
	sendMode,
	templateName,
	authorLabel,
	media,
	quotedProviderMessageId,
	localMessageId = createLocalMessageId(),
	createdAt = new Date().toISOString(),
}: {
	readonly body: string;
	readonly sendMode: "freeform" | "template" | "media";
	readonly templateName?: string;
	readonly authorLabel?: string;
	readonly media?: Message["media"];
	/** When replying, render the quoted preview on the optimistic bubble. */
	readonly quotedProviderMessageId?: string;
	readonly localMessageId?: string;
	readonly createdAt?: string;
}): Message => ({
	id: localMessageId,
	direction: "outbound",
	deliveryStatus: "queued",
	sendMode,
	authorLabel: authorLabel ?? "Operator",
	body,
	createdAt,
	templateName,
	media,
	...(quotedProviderMessageId ? { meta: { quotedProviderMessageId } } : {}),
});

export const markPendingSendAccepted = <
	TConversation extends { messages: readonly Message[]; unreadCount?: number },
>(
	conversation: TConversation,
	request: Pick<PendingSendRequest, "localMessageId">,
	serverMessage: Message,
): TConversation => ({
	...conversation,
	lastMessageAt: serverMessage.createdAt,
	...(typeof conversation.unreadCount === "number" ? { unreadCount: 0 } : {}),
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
