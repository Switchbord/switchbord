import { createDefaultInboxCacheStore } from "./create-store";
import { conversationKey, messageKey, scopeKey } from "./keys";
import { toJsonValue } from "./serialization";
import type {
	GetConversationMessagesInput,
	GetLatestMessageWatermarkInput,
	InboxCacheMessageRecord,
	InboxCacheStore,
	InboxCacheSyncStateRecord,
	LatestMessageWatermark,
	SerializableRecord,
	UpsertMessagesInput,
} from "./types";

export const upsertMessages = async ({
	store = createDefaultInboxCacheStore(),
	workspaceId,
	cacheOwnerId,
	conversationId,
	messages,
	now,
}: UpsertMessagesInput): Promise<void> => {
	const records = messages.map((message) => {
		const messageId = stringField(message, "id");
		const createdAt =
			stringValue(message.createdAt) ?? (now || new Date().toISOString());
		const meta = sanitizeMeta(message.meta);
		const clientMessageId =
			stringValue(message.clientMessageId) ??
			stringValue(meta?.clientMessageId) ??
			stringValue(meta?.client_message_id);
		const media = sanitizeMedia(message.media);
		const raw = pickMessageFields(message, { clientMessageId, media, meta });

		return {
			key: messageKey({ workspaceId, cacheOwnerId, conversationId, messageId }),
			scopeKey: scopeKey({ workspaceId, cacheOwnerId }),
			conversationKey: conversationKey({
				workspaceId,
				cacheOwnerId,
				conversationId,
			}),
			clientMessageKey: clientMessageId
				? [workspaceId, cacheOwnerId, clientMessageId].join("\u001f")
				: undefined,
			workspaceId,
			cacheOwnerId,
			conversationId,
			messageId,
			createdAt,
			clientMessageId,
			media,
			raw,
		} satisfies InboxCacheMessageRecord;
	});

	await store.upsertMessages(records);
	await upsertLatestSyncState(store, {
		workspaceId,
		cacheOwnerId,
		conversationId,
	});
};

export const getConversationMessagesFromCache = async ({
	store = createDefaultInboxCacheStore(),
	workspaceId,
	cacheOwnerId,
	conversationId,
}: GetConversationMessagesInput): Promise<InboxCacheMessageRecord[]> => {
	const messages = await store.getConversationMessages({
		workspaceId,
		cacheOwnerId,
		conversationId,
	});
	return sortMessages(messages);
};

export const getLatestMessageWatermark = async ({
	store = createDefaultInboxCacheStore(),
	workspaceId,
	cacheOwnerId,
	conversationId,
}: GetLatestMessageWatermarkInput): Promise<LatestMessageWatermark | null> => {
	const [latest] = sortMessages(
		await store.getConversationMessages({
			workspaceId,
			cacheOwnerId,
			conversationId,
		}),
	).slice(-1);

	if (!latest) {
		return null;
	}

	return {
		createdAt: latest.createdAt,
		messageId: latest.messageId,
	};
};

// BORD-513: read the persisted updatedAfter watermark for a
// conversation. Unlike getLatestMessageWatermark this does NOT scan
// cached message rows — it returns the watermark we committed after
// the last successful status-reconcile pass.
export interface GetLatestUpdatedWatermarkInput {
	readonly store?: InboxCacheStore;
	readonly workspaceId: string;
	readonly cacheOwnerId: string;
	readonly conversationId: string;
}

export interface LatestUpdatedMessageWatermark {
	readonly updatedAt: string;
	readonly messageId: string;
}

export const getLatestUpdatedWatermark = async ({
	store = createDefaultInboxCacheStore(),
	workspaceId,
	cacheOwnerId,
	conversationId,
}: GetLatestUpdatedWatermarkInput): Promise<LatestUpdatedMessageWatermark | null> => {
	const existing = await findSyncState(store, {
		workspaceId,
		cacheOwnerId,
		conversationId,
	});
	if (!existing?.latestMessageUpdatedAt || !existing.latestMessageUpdatedId) {
		return null;
	}
	return {
		updatedAt: existing.latestMessageUpdatedAt,
		messageId: existing.latestMessageUpdatedId,
	};
};

// BORD-513: persist the latestMessageUpdatedAt/Id watermark from a
// successful status-reconcile pass without disturbing the
// createdAt/messageId delta watermark.
export interface SetLatestUpdatedWatermarkInput
	extends GetLatestUpdatedWatermarkInput {
	readonly watermark: LatestUpdatedMessageWatermark;
}

export const setLatestUpdatedWatermark = async ({
	store = createDefaultInboxCacheStore(),
	workspaceId,
	cacheOwnerId,
	conversationId,
	watermark,
}: SetLatestUpdatedWatermarkInput): Promise<void> => {
	await mergeSyncState(
		store,
		{ workspaceId, cacheOwnerId, conversationId },
		{
			latestMessageUpdatedAt: watermark.updatedAt,
			latestMessageUpdatedId: watermark.messageId,
		},
	);
};

export const sortMessages = <
	T extends Pick<InboxCacheMessageRecord, "createdAt" | "messageId">,
>(
	messages: readonly T[],
): T[] =>
	[...messages].sort(
		(left, right) =>
			left.createdAt.localeCompare(right.createdAt) ||
			left.messageId.localeCompare(right.messageId),
	);

const upsertLatestSyncState = async (
	store: InboxCacheStore,
	scope: {
		workspaceId: string;
		cacheOwnerId: string;
		conversationId: string;
	},
) => {
	const latest = await getLatestMessageWatermark({ store, ...scope });
	if (!latest) {
		return;
	}

	await mergeSyncState(store, scope, {
		latestMessageCreatedAt: latest.createdAt,
		latestMessageId: latest.messageId,
	});
};

const findSyncState = async (
	store: InboxCacheStore,
	scope: {
		workspaceId: string;
		cacheOwnerId: string;
		conversationId: string;
	},
): Promise<InboxCacheSyncStateRecord | null> => {
	const targetKey = conversationKey(scope);
	const snapshot = await store.getSnapshot();
	return snapshot.syncStates.find((record) => record.key === targetKey) ?? null;
};

// BORD-513: merge-aware sync_state writer. Reads the existing row (if
// any) and overlays the partial update so independent watermarks
// (delta vs status-reconcile) don't clobber each other when written
// in separate passes.
const mergeSyncState = async (
	store: InboxCacheStore,
	scope: {
		workspaceId: string;
		cacheOwnerId: string;
		conversationId: string;
	},
	partial: Partial<
		Pick<
			InboxCacheSyncStateRecord,
			| "latestMessageCreatedAt"
			| "latestMessageId"
			| "latestMessageUpdatedAt"
			| "latestMessageUpdatedId"
			| "latestConversationUpdatedAt"
		>
	>,
) => {
	const existing = await findSyncState(store, scope);
	const lastSyncedAt = new Date().toISOString();
	const next: InboxCacheSyncStateRecord = {
		...(existing ?? {}),
		key: conversationKey(scope),
		scopeKey: scopeKey(scope),
		conversationKey: conversationKey(scope),
		workspaceId: scope.workspaceId,
		cacheOwnerId: scope.cacheOwnerId,
		conversationId: scope.conversationId,
		// Preserve any existing watermarks not being explicitly updated.
		...(existing?.latestMessageCreatedAt !== undefined
			? { latestMessageCreatedAt: existing.latestMessageCreatedAt }
			: {}),
		...(existing?.latestMessageId !== undefined
			? { latestMessageId: existing.latestMessageId }
			: {}),
		...(existing?.latestMessageUpdatedAt !== undefined
			? { latestMessageUpdatedAt: existing.latestMessageUpdatedAt }
			: {}),
		...(existing?.latestMessageUpdatedId !== undefined
			? { latestMessageUpdatedId: existing.latestMessageUpdatedId }
			: {}),
		...(existing?.latestConversationUpdatedAt !== undefined
			? { latestConversationUpdatedAt: existing.latestConversationUpdatedAt }
			: {}),
		// Apply the partial overlay (only non-undefined values overwrite).
		...stripUndefined(partial),
		lastSyncedAt,
	};
	await store.upsertSyncState(next);
};

const stripUndefined = <T extends Record<string, unknown>>(value: T): T => {
	const next = {} as Record<string, unknown>;
	for (const [key, raw] of Object.entries(value)) {
		if (raw !== undefined) next[key] = raw;
	}
	return next as T;
};

const stringField = (record: Record<string, unknown>, field: string) => {
	const value = record[field];
	if (typeof value !== "string") {
		throw new Error(`Inbox cache record is missing string field ${field}`);
	}
	return value;
};

const stringValue = (value: unknown) =>
	typeof value === "string" && value.length > 0 ? value : undefined;

const MESSAGE_RAW_FIELDS = [
	"id",
	"direction",
	"deliveryStatus",
	"sendMode",
	"authorLabel",
	"body",
	"createdAt",
	"providerMessageId",
	"templateName",
	"clientMessageId",
] as const;

const MEDIA_FIELDS = [
	"type",
	"url",
	"s3Key",
	"mimeType",
	"sha256",
	"caption",
	"filename",
	"sizeBytes",
] as const;

const META_FIELDS = [
	"errorCode",
	"interactiveReplyId",
	"mediaType",
	"clientMessageId",
	"client_message_id",
	"replyKind",
	"flowResponseRedacted",
	"flowResponseParseError",
	"deletedAt",
	"deletedBy",
	"reactionTargetProviderMessageId",
	"reactionEmoji",
] as const;

const FLOW_RESPONSE_HIDDEN_KEYS = new Set([
	"flow_token",
	"flowToken",
	"screen",
	"screen_id",
	"screenId",
]);

const sanitizeFlowResponseForCache = (value: unknown): unknown => {
	if (Array.isArray(value)) {
		const entries = value
			.map((entry) => sanitizeFlowResponseForCache(entry))
			.filter((entry) => entry !== undefined);
		return entries.length > 0 ? entries : undefined;
	}
	if (!isRecord(value)) {
		return sanitizeJsonField(value);
	}
	const sanitized: SerializableRecord = {};
	for (const [key, entry] of Object.entries(value)) {
		if (FLOW_RESPONSE_HIDDEN_KEYS.has(key)) continue;
		const jsonValue = sanitizeFlowResponseForCache(entry);
		if (jsonValue !== undefined) {
			sanitized[key] = jsonValue as SerializableRecord[string];
		}
	}
	return Object.keys(sanitized).length > 0 ? sanitized : undefined;
};

const pickMessageFields = (
	message: Record<string, unknown>,
	{
		clientMessageId,
		media,
		meta,
	}: {
		clientMessageId?: string;
		media?: SerializableRecord;
		meta?: SerializableRecord;
	},
): SerializableRecord => {
	const raw: SerializableRecord = {};
	for (const field of MESSAGE_RAW_FIELDS) {
		const value = sanitizeJsonField(message[field]);
		if (value !== undefined) {
			raw[field] = value;
		}
	}
	if (clientMessageId) {
		raw.clientMessageId = clientMessageId;
	}
	if (meta && Object.keys(meta).length > 0) {
		raw.meta = meta;
	}
	if (media && Object.keys(media).length > 0) {
		raw.media = media;
	}
	return raw;
};

const sanitizeMeta = (value: unknown): SerializableRecord | undefined => {
	if (!isRecord(value)) {
		return undefined;
	}

	const meta: SerializableRecord = {};
	for (const field of META_FIELDS) {
		const jsonValue =
			field === "flowResponseRedacted"
				? sanitizeFlowResponseForCache(value[field])
				: sanitizeJsonField(value[field]);
		if (jsonValue !== undefined) {
			meta[field] = jsonValue as SerializableRecord[string];
		}
	}
	return Object.keys(meta).length > 0 ? meta : undefined;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	value !== null &&
	typeof value === "object" &&
	!Array.isArray(value) &&
	!isBinaryObject(value);

const sanitizeJsonField = (value: unknown) => toJsonValue(value);

const sanitizeMedia = (value: unknown): SerializableRecord | undefined => {
	if (!isRecord(value)) {
		return undefined;
	}

	const media: SerializableRecord = {};
	for (const field of MEDIA_FIELDS) {
		const jsonValue = sanitizeJsonField(value[field]);
		if (jsonValue === undefined) {
			continue;
		}
		media[field] = jsonValue;
	}

	return typeof media.type === "string" ? media : undefined;
};

const isBinaryObject = (value: object) =>
	(typeof Blob !== "undefined" && value instanceof Blob) ||
	(typeof File !== "undefined" && value instanceof File) ||
	(typeof ArrayBuffer !== "undefined" &&
		(value instanceof ArrayBuffer || ArrayBuffer.isView(value))) ||
	(typeof ReadableStream !== "undefined" && value instanceof ReadableStream);
