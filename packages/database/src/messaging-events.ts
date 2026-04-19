/**
 * BORD-220: Messaging event emitters
 *
 * Fire-and-forget event logging for key messaging lifecycle events.
 * Each emitter inserts a row into `messaging_events` and wraps the
 * operation in try/catch so a logging failure never blocks the
 * primary business operation (fail-open).
 */

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../types";
import { keys, resolveSupabaseServerKey } from "../keys";

// ─── Internal admin client (avoids circular import from ./impl) ───

const createMessagingEventsClient = (): SupabaseClient<Database> => {
	const env = keys();
	return createClient<Database>(
		env.NEXT_PUBLIC_SUPABASE_URL,
		resolveSupabaseServerKey(env),
	);
};

// ─── Event type constants ───

export const MESSAGING_EVENT_MESSAGE_SENT = "message.sent" as const;
export const MESSAGING_EVENT_MESSAGE_STATUS_UPDATED = "message.status_updated" as const;
export const MESSAGING_EVENT_INBOUND_MESSAGE_RECEIVED = "message.inbound_received" as const;
export const MESSAGING_EVENT_CONVERSATION_STATE_CHANGED = "conversation.state_changed" as const;

export type MessagingEventType =
	| typeof MESSAGING_EVENT_MESSAGE_SENT
	| typeof MESSAGING_EVENT_MESSAGE_STATUS_UPDATED
	| typeof MESSAGING_EVENT_INBOUND_MESSAGE_RECEIVED
	| typeof MESSAGING_EVENT_CONVERSATION_STATE_CHANGED;

// ─── Internal insert helper ───

const insertMessagingEvent = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly eventType: MessagingEventType;
		readonly entityId: string;
		readonly entityType: "message" | "conversation";
		readonly payload: Record<string, unknown>;
		readonly traceId?: string;
		readonly category?: string;
	},
): Promise<void> => {
	const { error } = await admin.from("messaging_events").insert({
		workspace_id: input.workspaceId,
		event_type: input.eventType,
		entity_id: input.entityId,
		entity_type: input.entityType,
		payload: input.payload as unknown as Json,
		trace_id: input.traceId ?? null,
		category: input.category ?? "other",
	});

	if (error) {
		// Fail-open: log but never throw
		console.warn(
			`[messaging-events] failed to insert ${input.eventType} event for ${input.entityType} ${input.entityId}: ${error.message}`,
		);
	}
};

// ─── Public emitter functions ───

/**
 * Emit a `message.sent` event when an outbound message is dispatched.
 * Call from outbox executor (message.dispatch job) or campaign dispatch.
 */
export const emitMessageSent = async (
	workspaceId: string,
	messageId: string,
	traceId?: string,
): Promise<void> => {
	try {
		await insertMessagingEvent(createMessagingEventsClient(), {
			workspaceId,
			eventType: MESSAGING_EVENT_MESSAGE_SENT,
			entityId: messageId,
			entityType: "message",
			payload: {},
			traceId,
		});
	} catch (err) {
		console.warn(
			`[messaging-events] emitMessageSent failed for message ${messageId}: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
};

/**
 * Emit a `message.status_updated` event when a Meta webhook delivers
 * a status update (delivered, read, failed, etc.).
 */
export const emitMessageStatusUpdated = async (
	workspaceId: string,
	messageId: string,
	status: string,
	traceId?: string,
): Promise<void> => {
	try {
		await insertMessagingEvent(createMessagingEventsClient(), {
			workspaceId,
			eventType: MESSAGING_EVENT_MESSAGE_STATUS_UPDATED,
			entityId: messageId,
			entityType: "message",
			payload: { status },
			traceId,
		});
	} catch (err) {
		console.warn(
			`[messaging-events] emitMessageStatusUpdated failed for message ${messageId}: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
};

/**
 * Emit a `message.inbound_received` event when a new inbound message
 * arrives via webhook.
 */
export const emitInboundMessageReceived = async (
	workspaceId: string,
	messageId: string,
	conversationId: string,
	traceId?: string,
): Promise<void> => {
	try {
		await insertMessagingEvent(createMessagingEventsClient(), {
			workspaceId,
			eventType: MESSAGING_EVENT_INBOUND_MESSAGE_RECEIVED,
			entityId: messageId,
			entityType: "message",
			payload: { conversationId },
			traceId,
		});
	} catch (err) {
		console.warn(
			`[messaging-events] emitInboundMessageReceived failed for message ${messageId}: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
};

/**
 * Emit a `conversation.state_changed` event when a conversation's
 * status or assignment changes.
 */
export const emitConversationStateChanged = async (
	workspaceId: string,
	conversationId: string,
	changeType: string,
	traceId?: string,
): Promise<void> => {
	try {
		await insertMessagingEvent(createMessagingEventsClient(), {
			workspaceId,
			eventType: MESSAGING_EVENT_CONVERSATION_STATE_CHANGED,
			entityId: conversationId,
			entityType: "conversation",
			payload: { changeType },
			traceId,
		});
	} catch (err) {
		console.warn(
			`[messaging-events] emitConversationStateChanged failed for conversation ${conversationId}: ${err instanceof Error ? err.message : String(err)}`,
		);
	}
};
