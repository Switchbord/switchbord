import { getInboxCacheStore } from "./create-store";
import { conversationKey, scopeKey } from "./keys";
import { sortMessages } from "./messages";
import { captureCacheClearEvent } from "./posthog";
import type {
	ClearWorkspaceCacheInput,
	InboxCacheConversationRecord,
	InboxCacheMessageRecord,
	PruneForeignOwnersInput,
	PruneForeignOwnersResult,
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

// BORD-512 P2-D: cross-owner residue cleanup. Deletes every row in
// every table whose `cacheOwnerId` is NOT `keepCacheOwnerId`. Used by
// `useInboxCacheLifecycle` on cold mount and periodically during long-
// running sessions to evict on-disk data belonging to a previous
// operator on a shared browser.
//
// Telemetry: emits one `inbox_cache_clear` event with
// `clear_reason: "foreign_owner_residue"` if any rows were actually
// deleted. The `workspace_id` field is set to an empty string because
// the operation spans all workspaces; downstream PostHog dashboards
// should treat empty workspace_id on this specific reason as expected.
//
// Best-effort: telemetry failures are swallowed; the deletion itself
// is the contract. If the store doesn't implement `pruneForeignOwners`
// (legacy in-tree alternatives), returns `supportedByStore: false`
// and a zero-result without throwing.
export const pruneForeignOwners = async ({
	store = getInboxCacheStore(),
	keepCacheOwnerId,
}: PruneForeignOwnersInput): Promise<PruneForeignOwnersResult> => {
	if (typeof store.pruneForeignOwners !== "function") {
		return {
			supportedByStore: false,
			deletedRows: 0,
			deletedMessages: 0,
			deletedConversations: 0,
			deletedSyncStates: 0,
			deletedOperators: 0,
			deletedMetadata: 0,
		};
	}
	const storeResult = await store.pruneForeignOwners({ keepCacheOwnerId });
	const deletedRows =
		storeResult.deletedMessages +
		storeResult.deletedConversations +
		storeResult.deletedSyncStates +
		storeResult.deletedOperators +
		storeResult.deletedMetadata;

	if (deletedRows > 0) {
		try {
			const cacheOwnerIdHash = await hashCacheOwnerIdForEvent(keepCacheOwnerId);
			captureCacheClearEvent({
				// Cross-owner cleanup spans all workspaces. Downstream
				// dashboards should treat empty workspace_id on this
				// specific clear_reason as expected.
				workspace_id: "",
				cache_owner_id_hash: cacheOwnerIdHash,
				clear_reason: "foreign_owner_residue",
				previous_schema_version: INBOX_CACHE_VERSION,
				next_schema_version: INBOX_CACHE_VERSION,
			});
		} catch {
			// Defensive: telemetry must never affect the deletion outcome.
		}
	}

	return {
		supportedByStore: true,
		deletedRows,
		...storeResult,
	};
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
	// Age applies to whole conversations, as the cache design intends
	// ("prune conversations not accessed in 30 days"): one whose newest cached
	// message is past the cutoff goes entirely. Deleting old messages one by
	// one cut active threads short, and the sync never fetches rows older
	// than the cache again.
	for (const conversationId of selectInactiveConversationIds(
		messages,
		cutoffMs,
	)) {
		deletedConversationIds.add(conversationId);
	}
	const messageKeysToDelete = new Set<string>();

	for (const record of messages) {
		if (deletedConversationIds.has(record.conversationId)) {
			messageKeysToDelete.add(record.key);
		}
	}

	// Drops each conversation's oldest rows, so what stays is still one
	// contiguous run up to the newest message.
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
			// A conversation's sync cursors go with its messages, so its next
			// open loads the latest window instead of resuming from them.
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

const selectInactiveConversationIds = (
	messages: readonly InboxCacheMessageRecord[],
	cutoffMs: number,
): string[] => {
	const newestByConversation = new Map<string, number>();
	for (const message of messages) {
		const parsed = Date.parse(message.createdAt);
		if (!Number.isFinite(parsed)) continue;
		const current = newestByConversation.get(message.conversationId);
		if (current === undefined || parsed > current) {
			newestByConversation.set(message.conversationId, parsed);
		}
	}
	return Array.from(newestByConversation)
		.filter(([, newest]) => newest < cutoffMs)
		.map(([conversationId]) => conversationId);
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
