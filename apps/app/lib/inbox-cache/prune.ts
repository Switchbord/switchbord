import { getInboxCacheStore } from "./create-store";
import { conversationKey, scopeKey } from "./keys";
import { sortMessages } from "./messages";
import { captureCacheClearEvent } from "./posthog";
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

// BORD-512 P2-B: deterministic SHA-256 hash of the cacheOwnerId for the
// `inbox_cache_clear` event payload. Mirrors the hash used by
// DexieInboxCacheStore.recoverFromOpenFailure so all clear-reason rows
// in PostHog can be correlated to the same anonymous owner identifier.
// Falls back to a length-tagged stub when SubtleCrypto isn't available
// (older SSR shells, JSDOM without crypto).
const hashCacheOwnerIdForEvent = async (
	cacheOwnerId: string,
): Promise<string> => {
	if (
		typeof globalThis === "undefined" ||
		!globalThis.crypto ||
		!globalThis.crypto.subtle
	) {
		return `nohash:${cacheOwnerId.length}`;
	}
	const encoder = new TextEncoder();
	const digest = await globalThis.crypto.subtle.digest(
		"SHA-256",
		encoder.encode(cacheOwnerId),
	);
	const bytes = new Uint8Array(digest);
	let hex = "";
	for (let index = 0; index < bytes.length; index += 1) {
		const byte = bytes[index];
		if (byte === undefined) continue;
		hex += byte.toString(16).padStart(2, "0");
	}
	return hex;
};

export const clearWorkspaceCache = async ({
	store = getInboxCacheStore(),
	workspaceId,
	cacheOwnerId,
	reason = "manual",
}: ClearWorkspaceCacheInput): Promise<void> => {
	await store.clearWorkspace({ workspaceId, cacheOwnerId });
	// BORD-512 P2-B: explicit-clear path also emits inbox_cache_clear so
	// ops can attribute wipes to lifecycle transitions (signed_out,
	// user_switch, workspace_switch) and distinguish them from the
	// version_error wipes coming out of DexieInboxCacheStore. The PostHog
	// emit must not break the clear itself if SubtleCrypto / capture
	// throws — wrap defensively.
	try {
		const cacheOwnerIdHash = await hashCacheOwnerIdForEvent(cacheOwnerId);
		captureCacheClearEvent({
			workspace_id: workspaceId,
			cache_owner_id_hash: cacheOwnerIdHash,
			clear_reason: reason,
			previous_schema_version: INBOX_CACHE_VERSION,
			next_schema_version: INBOX_CACHE_VERSION,
		});
	} catch {
		// Defensive: telemetry must never affect the wipe outcome.
	}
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
