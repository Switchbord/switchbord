import type { ConversationScope, InboxCacheScope, MessageScope } from "./types";

const SEPARATOR = "\u001f";

export const scopeKey = ({ workspaceId, cacheOwnerId }: InboxCacheScope) =>
	[workspaceId, cacheOwnerId].join(SEPARATOR);

export const conversationKey = ({
	workspaceId,
	cacheOwnerId,
	conversationId,
}: ConversationScope) =>
	[workspaceId, cacheOwnerId, conversationId].join(SEPARATOR);

export const messageKey = ({
	workspaceId,
	cacheOwnerId,
	conversationId,
	messageId,
}: MessageScope) =>
	[workspaceId, cacheOwnerId, conversationId, messageId].join(SEPARATOR);
