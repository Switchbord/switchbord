import { createDefaultInboxCacheStore } from "./create-store";
import { conversationKey, messageKey, scopeKey } from "./keys";
import { toJsonValue } from "./serialization";
import type {
	GetConversationMessagesInput,
	GetLatestMessageWatermarkInput,
	InboxCacheMessageRecord,
	InboxCacheStore,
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

	const lastSyncedAt = new Date().toISOString();
	await store.upsertSyncState({
		key: conversationKey(scope),
		scopeKey: scopeKey(scope),
		conversationKey: conversationKey(scope),
		...scope,
		latestMessageCreatedAt: latest.createdAt,
		latestMessageId: latest.messageId,
		lastSyncedAt,
	});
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
] as const;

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
		const jsonValue = sanitizeJsonField(value[field]);
		if (jsonValue !== undefined) {
			meta[field] = jsonValue;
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
