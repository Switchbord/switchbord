const INBOX_PATH = "/inbox";
const CONVERSATION_PARAM = "conversation";

/**
 * Build the authenticated, same-workspace handoff URL for an inbox conversation.
 *
 * The link intentionally carries only the opaque conversation id. Workspace access
 * and membership checks remain enforced by the existing /inbox route and inbox
 * conversation APIs after the recipient signs in.
 */
export const buildConversationHandoffPath = (
	conversationId: string,
): string => {
	const params = new URLSearchParams({ [CONVERSATION_PARAM]: conversationId });
	return `${INBOX_PATH}?${params.toString()}`;
};

export const buildConversationHandoffUrl = (
	conversationId: string,
	origin: string,
): string => {
	return new URL(
		buildConversationHandoffPath(conversationId),
		origin,
	).toString();
};
