import { getInboxCacheStore } from "./create-store";
import { conversationKey, scopeKey } from "./keys";
import { sortMessages } from "./messages";
import type {
	ClearWorkspaceCacheInput,
	InboxCacheConversationRecord,
	InboxCacheMessageRecord,
	PruneWorkspaceCacheInput,
	PruneWorkspaceCacheResult,
} from "./types";
import { INBOX_CACHE_VERSION } from "./types";

const DEFAULT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_MESSAGES_PER_CONVERSATION = 500;
const DEFAULT_MAX_CONVERSATIONS = 250;

export const clearWorkspaceCache = async ({
	store = getInboxCacheStore(),
	workspaceId,
	cacheOwnerId,
}: ClearWorkspaceCacheInput): Promise<void> => {
	await store.clearWorkspace({ workspaceId, cacheOwnerId });
};

export const pruneWorkspaceCache = async ({
	store = getInboxCacheStore(),
	workspaceId,
	cacheOwnerId,
	now = new Date().toISOString(),
	maxAgeMs = DEFAULT_MAX_AGE_MS,
	maxMessagesPerConversation = DEFAULT_MAX_MESSAGES_PER_CONVERSATION,
	maxConversations = DEFAULT_MAX_CONVERSATIONS,
}: PruneWorkspaceCacheInput): Promise<PruneWorkspaceCacheResult> => {
	validatePruneOptions({
		now,
		maxAgeMs,
		maxMessagesPerConversation,
		maxConversations,
	});

	const scope = { workspaceId, cacheOwnerId };
	const cutoffMs = Date.parse(now) - maxAgeMs;
	const [messages, conversations] = await Promise.all([
		store.getMessages(scope),
		store.getConversations(scope),
	]);

	const conversationKeysToDelete = new Set(
		selectExpiredConversations(conversations, cutoffMs).map(
			(record) => record.key,
		),
	);
	for (const record of selectOverflowConversations(
		conversations,
		maxConversations,
	)) {
		conversationKeysToDelete.add(record.key);
	}

	const deletedConversationIds = new Set(
		conversations
			.filter((record) => conversationKeysToDelete.has(record.key))
			.map((record) => record.conversationId),
	);
	const messageKeysToDelete = new Set<string>();

	for (const record of messages) {
		if (
			deletedConversationIds.has(record.conversationId) ||
			isExpired(record.createdAt, cutoffMs)
		) {
			messageKeysToDelete.add(record.key);
		}
	}

	for (const record of selectOverflowMessages(
		messages.filter((message) => !messageKeysToDelete.has(message.key)),
		maxMessagesPerConversation,
	)) {
		messageKeysToDelete.add(record.key);
	}

	const [deletedMessages, deletedConversations, deletedSyncStates] =
		await Promise.all([
			store.deleteMessages(Array.from(messageKeysToDelete)),
			store.deleteConversations(Array.from(conversationKeysToDelete)),
			store.deleteSyncStates(
				Array.from(deletedConversationIds).map((conversationId) =>
					conversationKey({ workspaceId, cacheOwnerId, conversationId }),
				),
			),
		]);

	await store.upsertMetadata({
		key: scopeKey(scope),
		scopeKey: scopeKey(scope),
		workspaceId,
		cacheOwnerId,
		// BORD-512/BORD-513 P1: cache_metadata.schemaVersion is now pure
		// observability tied to the Dexie version. Use the canonical
		// constant so the post-prune row doesn't silently rewrite the
		// version field to a stale literal.
		schemaVersion: INBOX_CACHE_VERSION,
		createdAt: now,
		lastPrunedAt: now,
	});

	return { deletedMessages, deletedConversations, deletedSyncStates };
};

const validatePruneOptions = ({
	now,
	maxAgeMs,
	maxMessagesPerConversation,
	maxConversations,
}: Required<
	Pick<
		PruneWorkspaceCacheInput,
		"now" | "maxAgeMs" | "maxMessagesPerConversation" | "maxConversations"
	>
>) => {
	if (!Number.isFinite(Date.parse(now))) {
		throw new Error("Inbox cache prune requires a valid now timestamp");
	}
	assertNonNegativeFiniteInteger("maxAgeMs", maxAgeMs);
	assertNonNegativeFiniteInteger(
		"maxMessagesPerConversation",
		maxMessagesPerConversation,
	);
	assertNonNegativeFiniteInteger("maxConversations", maxConversations);
};

const assertNonNegativeFiniteInteger = (name: string, value: number) => {
	if (!Number.isFinite(value) || value < 0 || !Number.isInteger(value)) {
		throw new Error(
			`Inbox cache prune option ${name} must be a non-negative finite integer`,
		);
	}
};

const selectExpiredConversations = (
	conversations: readonly InboxCacheConversationRecord[],
	cutoffMs: number,
) =>
	conversations.filter((conversation) =>
		isExpired(conversation.lastMessageAt, cutoffMs),
	);

const selectOverflowConversations = (
	conversations: readonly InboxCacheConversationRecord[],
	maxConversations: number,
) => {
	return [...conversations]
		.sort(
			(left, right) =>
				right.lastMessageAt.localeCompare(left.lastMessageAt) ||
				right.conversationId.localeCompare(left.conversationId),
		)
		.slice(maxConversations);
};

const selectOverflowMessages = (
	messages: readonly InboxCacheMessageRecord[],
	maxMessagesPerConversation: number,
) => {
	const byConversation = new Map<string, InboxCacheMessageRecord[]>();
	for (const message of messages) {
		const existing = byConversation.get(message.conversationId) ?? [];
		existing.push(message);
		byConversation.set(message.conversationId, existing);
	}

	return Array.from(byConversation.values()).flatMap((conversationMessages) => {
		const sorted = sortMessages(conversationMessages);
		const overflowCount = sorted.length - maxMessagesPerConversation;
		return overflowCount > 0 ? sorted.slice(0, overflowCount) : [];
	});
};

const isExpired = (timestamp: string, cutoffMs: number) => {
	const parsed = Date.parse(timestamp);
	return Number.isFinite(parsed) && parsed < cutoffMs;
};
