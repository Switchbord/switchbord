import { getInboxCacheStore } from "./create-store";
import { conversationKey, scopeKey } from "./keys";
import { toJsonValue } from "./serialization";
import type {
	InboxCacheConversationRecord,
	SerializableRecord,
	UpsertConversationsInput,
} from "./types";

export const upsertConversations = async ({
	store = getInboxCacheStore(),
	workspaceId,
	cacheOwnerId,
	conversations,
	now,
}: UpsertConversationsInput): Promise<void> => {
	const records = conversations.map((conversation) => {
		const conversationId = stringField(conversation, "id");
		const currentTime = now || new Date().toISOString();
		const lastMessageAt =
			stringValue(conversation.lastMessageAt) ?? currentTime;
		const updatedAt = stringValue(conversation.updatedAt) ?? lastMessageAt;
		const unreadCount = numberValue(conversation.unreadCount) ?? 0;
		const assignee = sanitizeJsonField(conversation.assignee);
		const assignees = sanitizeJsonField(conversation.assignees);
		const raw = pickConversationFields(conversation);

		return {
			key: conversationKey({ workspaceId, cacheOwnerId, conversationId }),
			scopeKey: scopeKey({ workspaceId, cacheOwnerId }),
			conversationKey: conversationKey({
				workspaceId,
				cacheOwnerId,
				conversationId,
			}),
			workspaceId,
			cacheOwnerId,
			conversationId,
			lastMessageAt,
			updatedAt,
			unreadCount,
			archivedAt: nullableString(conversation.archivedAt),
			closedAt: nullableString(conversation.closedAt),
			assignee,
			assignees,
			raw,
		} satisfies InboxCacheConversationRecord;
	});

	await store.upsertConversations(records);
};

const CONVERSATION_RAW_FIELDS = [
	"id",
	"assignmentStatus",
	"status",
	"queue",
	"unreadCount",
	"lastMessageAt",
	"serviceWindowClosesAt",
	"serviceWindowState",
	"slaDeadline",
	"slaBreached",
	"slaFirstResponseAt",
	"pinnedAt",
	"mutedUntil",
	"robotPausedUntil",
	"inboundBlockedAt",
	"closedAt",
	"archivedAt",
	"updatedAt",
	"isGroup",
] as const;

const pickConversationFields = (
	conversation: Record<string, unknown>,
): SerializableRecord => {
	const raw: SerializableRecord = {};
	for (const field of CONVERSATION_RAW_FIELDS) {
		const value = sanitizeJsonField(conversation[field]);
		if (value !== undefined) {
			raw[field] = value;
		}
	}

	const contact = pickContactSummary(conversation.contact);
	if (contact) {
		raw.contact = contact;
	}
	const campaign = pickObjectFields(conversation.campaign, ["id", "name"]);
	if (campaign) {
		raw.campaign = campaign;
	}
	const group = pickObjectFields(conversation.group, [
		"id",
		"name",
		"participantCount",
	]);
	if (group) {
		raw.group = group;
	}
	const tags = sanitizeJsonField(conversation.tags);
	if (Array.isArray(tags)) {
		raw.tags = tags;
	}
	const quickActions = sanitizeJsonField(conversation.quickActions);
	if (Array.isArray(quickActions)) {
		raw.quickActions = quickActions;
	}

	return raw;
};

const pickContactSummary = (value: unknown): SerializableRecord | undefined => {
	const contact = pickObjectFields(value, [
		"id",
		"name",
		"phoneNumber",
		"subscriberStatus",
		"consentState",
	]);
	return contact && Object.keys(contact).length > 0 ? contact : undefined;
};

const pickObjectFields = (
	value: unknown,
	fields: readonly string[],
): SerializableRecord | undefined => {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		return undefined;
	}
	const source = value as Record<string, unknown>;
	const target: SerializableRecord = {};
	for (const field of fields) {
		const sanitized = sanitizeJsonField(source[field]);
		if (sanitized !== undefined) {
			target[field] = sanitized;
		}
	}
	return target;
};

const sanitizeJsonField = (value: unknown) => toJsonValue(value);

const stringField = (record: Record<string, unknown>, field: string) => {
	const value = record[field];
	if (typeof value !== "string") {
		throw new Error(`Inbox cache record is missing string field ${field}`);
	}
	return value;
};

const stringValue = (value: unknown) =>
	typeof value === "string" && value.length > 0 ? value : undefined;

const nullableString = (value: unknown) =>
	value === null || typeof value === "string" ? value : undefined;

const numberValue = (value: unknown) =>
	typeof value === "number" && Number.isFinite(value) ? value : undefined;
