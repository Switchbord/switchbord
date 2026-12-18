/**
 * AI "needs a reply" triage (Settings → Inbox): workspace settings and the
 * per-conversation answer. Tables: supabase/migrations/20261218120000_inbox_reply_triage.sql.
 *
 * Every read here is fail-soft: the code can deploy before the owner applies
 * the migration, and a missing table must never break the inbox or the worker.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Row } from "../../types";

export const REPLY_TRIAGE_DEFAULT_MODEL = "google/gemini-2.5-flash-lite";
export const REPLY_TRIAGE_MAX_CONTEXT_MESSAGES = 5;
export const REPLY_TRIAGE_DEFAULT_CONTEXT_MESSAGES = 5;
const REASON_MAX_LENGTH = 200;
const ERROR_MAX_LENGTH = 500;

// OpenRouter model ids: "<author>/<slug>", optional ":variant", "~" aliases.
const MODEL_ID_PATTERN = /^~?[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._:-]*$/i;

export const isValidReplyTriageModelId = (value: string): boolean =>
	value.length >= 3 && value.length <= 200 && MODEL_ID_PATTERN.test(value);

export interface ReplyTriageSettings {
	readonly workspaceId: string;
	readonly enabled: boolean;
	readonly model: string;
	readonly contextMessages: number;
	readonly lastSuccessAt: string | null;
	readonly lastError: string | null;
	readonly lastErrorAt: string | null;
	readonly updatedAt: string | null;
}

export interface ReplyTriageSettingsResult {
	/** False until the migration is applied. */
	readonly available: boolean;
	readonly settings: ReplyTriageSettings;
}

export interface ConversationReplyTriageRow {
	readonly conversationId: string;
	readonly messageId: string;
	readonly messageCreatedAt: string;
	readonly lastMessageAt: string;
	readonly needsReply: boolean;
	readonly reason: string | null;
	readonly model: string | null;
	readonly classifiedAt: string;
}

export interface ReplyTriageContextMessage {
	readonly id: string;
	readonly direction: string;
	readonly body: string;
	readonly sendMode: string | null;
	readonly mediaType: string | null;
	readonly createdAt: string;
}

export interface ReplyTriageCandidate {
	readonly conversationId: string;
	readonly lastMessageAt: string;
	/** Latest customer or business message (system rows ignored). */
	readonly latest: {
		readonly id: string;
		readonly direction: "inbound" | "outbound";
		readonly createdAt: string;
		/** When the row was stored (updated_at): inbound created_at is WhatsApp's send time. */
		readonly storedAt: string;
	} | null;
	readonly previous: ConversationReplyTriageRow | null;
}

export interface ConversationReplyTriageWrite {
	readonly conversationId: string;
	readonly messageId: string;
	readonly messageCreatedAt: string;
	readonly lastMessageAt: string;
	readonly needsReply: boolean;
	readonly reason: string | null;
	readonly model: string | null;
}

type SettingsRow = {
	readonly workspace_id: string;
	readonly enabled: boolean;
	readonly model: string;
	readonly context_messages: number;
	readonly last_success_at: string | null;
	readonly last_error: string | null;
	readonly last_error_at: string | null;
	readonly updated_at: string | null;
};

type TriageRow = {
	readonly conversation_id: string;
	readonly message_id: string;
	readonly message_created_at: string;
	readonly last_message_at: string;
	readonly needs_reply: boolean;
	readonly reason: string | null;
	readonly model: string | null;
	readonly classified_at: string;
};

type PostgrestErrorLike = {
	readonly code?: string;
	readonly message?: string;
} | null;

const SETTINGS_COLUMNS =
	"workspace_id, enabled, model, context_messages, last_success_at, last_error, last_error_at, updated_at";
const TRIAGE_COLUMNS =
	"conversation_id, message_id, message_created_at, last_message_at, needs_reply, reason, model, classified_at";

/** True when PostgREST reports the table as missing (migration not applied). */
export const isMissingReplyTriageTable = (
	error: PostgrestErrorLike,
): boolean => {
	if (!error) return false;
	if (error.code === "42P01" || error.code === "PGRST205") return true;
	const message = error.message ?? "";
	return (
		/relation .* does not exist/i.test(message) ||
		/could not find the table/i.test(message)
	);
};

// Untyped: generated types lag this migration.
// biome-ignore lint/suspicious/noExplicitAny: generated types intentionally lag migration.
const untyped = (admin: SupabaseClient<Database>) => admin as any;

const clampContextMessages = (value: unknown): number => {
	const parsed = typeof value === "number" ? Math.trunc(value) : Number.NaN;
	if (!Number.isFinite(parsed)) return REPLY_TRIAGE_DEFAULT_CONTEXT_MESSAGES;
	return Math.min(REPLY_TRIAGE_MAX_CONTEXT_MESSAGES, Math.max(1, parsed));
};

const defaultSettings = (workspaceId: string): ReplyTriageSettings => ({
	workspaceId,
	enabled: false,
	model: REPLY_TRIAGE_DEFAULT_MODEL,
	contextMessages: REPLY_TRIAGE_DEFAULT_CONTEXT_MESSAGES,
	lastSuccessAt: null,
	lastError: null,
	lastErrorAt: null,
	updatedAt: null,
});

const mapSettings = (row: SettingsRow): ReplyTriageSettings => ({
	workspaceId: row.workspace_id,
	enabled: row.enabled === true,
	model: isValidReplyTriageModelId(row.model)
		? row.model
		: REPLY_TRIAGE_DEFAULT_MODEL,
	contextMessages: clampContextMessages(row.context_messages),
	lastSuccessAt: row.last_success_at,
	lastError: row.last_error,
	lastErrorAt: row.last_error_at,
	updatedAt: row.updated_at,
});

const mapTriage = (row: TriageRow): ConversationReplyTriageRow => ({
	conversationId: row.conversation_id,
	messageId: row.message_id,
	messageCreatedAt: row.message_created_at,
	lastMessageAt: row.last_message_at,
	needsReply: row.needs_reply === true,
	reason: row.reason,
	model: row.model,
	classifiedAt: row.classified_at,
});

export const getReplyTriageSettings = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
): Promise<ReplyTriageSettingsResult> => {
	const result = await untyped(admin)
		.from("inbox_reply_triage_settings")
		.select(SETTINGS_COLUMNS)
		.eq("workspace_id", workspaceId)
		.maybeSingle();
	if (result.error) {
		if (isMissingReplyTriageTable(result.error)) {
			return { available: false, settings: defaultSettings(workspaceId) };
		}
		throw new Error(`load reply triage settings: ${result.error.message}`);
	}
	return {
		available: true,
		settings: result.data
			? mapSettings(result.data as SettingsRow)
			: defaultSettings(workspaceId),
	};
};

export const saveReplyTriageSettings = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly enabled: boolean;
		readonly model: string;
		readonly contextMessages: number;
		readonly userId: string | null;
	},
): Promise<ReplyTriageSettings> => {
	if (!isValidReplyTriageModelId(input.model)) {
		throw new Error("invalid_reply_triage_model");
	}
	const result = await untyped(admin)
		.from("inbox_reply_triage_settings")
		.upsert(
			{
				workspace_id: input.workspaceId,
				enabled: input.enabled,
				model: input.model,
				context_messages: clampContextMessages(input.contextMessages),
				updated_by: input.userId,
			},
			{ onConflict: "workspace_id" },
		)
		.select(SETTINGS_COLUMNS)
		.single();
	if (result.error) {
		if (isMissingReplyTriageTable(result.error)) {
			throw new Error("reply_triage_migration_required");
		}
		throw new Error(`save reply triage settings: ${result.error.message}`);
	}
	if (!input.enabled) {
		// Off means no ! anywhere: stored answers would keep showing until each
		// conversation's next message. Turning it on again re-checks recent chats.
		const cleared = await untyped(admin)
			.from("conversation_reply_triage")
			.delete()
			.eq("workspace_id", input.workspaceId);
		if (cleared.error && !isMissingReplyTriageTable(cleared.error)) {
			throw new Error(`clear reply triage answers: ${cleared.error.message}`);
		}
	}
	return mapSettings(result.data as SettingsRow);
};

/** Workspaces with triage on. `available: false` while the migration is missing. */
export const listEnabledReplyTriageSettings = async (
	admin: SupabaseClient<Database>,
): Promise<{
	readonly available: boolean;
	readonly settings: readonly ReplyTriageSettings[];
}> => {
	const result = await untyped(admin)
		.from("inbox_reply_triage_settings")
		.select(SETTINGS_COLUMNS)
		.eq("enabled", true)
		.limit(500);
	if (result.error) {
		if (isMissingReplyTriageTable(result.error)) {
			return { available: false, settings: [] };
		}
		throw new Error(`list reply triage settings: ${result.error.message}`);
	}
	return {
		available: true,
		settings: ((result.data ?? []) as SettingsRow[]).map(mapSettings),
	};
};

/** The worker's last outcome, shown in Settings. Best effort. */
export const recordReplyTriageOutcome = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	outcome:
		| { readonly ok: true }
		| { readonly ok: false; readonly error: string },
): Promise<void> => {
	const now = new Date().toISOString();
	const patch = outcome.ok
		? { last_success_at: now, last_error: null, last_error_at: null }
		: {
				last_error: outcome.error.slice(0, ERROR_MAX_LENGTH),
				last_error_at: now,
			};
	const result = await untyped(admin)
		.from("inbox_reply_triage_settings")
		.update(patch)
		.eq("workspace_id", workspaceId);
	if (result.error && !isMissingReplyTriageTable(result.error)) {
		console.warn(
			`[reply-triage] record outcome for ${workspaceId}: ${result.error.message}`,
		);
	}
};

type CandidateRpcRow = {
	readonly conversation_id: string;
	readonly last_message_at: string;
	readonly metadata: Row<"conversations">["metadata"];
	readonly latest_message_id: string | null;
	readonly latest_direction: string | null;
	readonly latest_created_at: string | null;
	readonly latest_updated_at: string | null;
	readonly previous_message_id: string | null;
	readonly previous_message_created_at: string | null;
	readonly previous_last_message_at: string | null;
	readonly previous_needs_reply: boolean | null;
	readonly previous_reason: string | null;
	readonly previous_model: string | null;
	readonly previous_classified_at: string | null;
};

/**
 * Conversations active since `since` whose stored answer is missing or was
 * taken at another `last_message_at`, newest first, with their latest
 * customer/business message. Filtered in SQL before the limit
 * (public.list_reply_triage_candidates), so conversations already handled
 * never crowd out one that is waiting.
 */
export const listReplyTriageCandidates = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly since: string;
		readonly limit: number;
		/** Conversations to leave out, e.g. WhatsApp groups. */
		readonly exclude?: (row: Row<"conversations">) => boolean;
	},
): Promise<readonly ReplyTriageCandidate[]> => {
	const result = await untyped(admin).rpc("list_reply_triage_candidates", {
		p_workspace_id: input.workspaceId,
		p_since: input.since,
		p_limit: input.limit,
	});
	if (result.error) {
		throw new Error(`list reply triage candidates: ${result.error.message}`);
	}
	return ((result.data ?? []) as CandidateRpcRow[])
		.filter(
			(row) =>
				!input.exclude?.({
					id: row.conversation_id,
					metadata: row.metadata,
				} as Row<"conversations">),
		)
		.map((row) => ({
			conversationId: row.conversation_id,
			lastMessageAt: row.last_message_at,
			latest:
				row.latest_message_id &&
				row.latest_created_at &&
				(row.latest_direction === "inbound" ||
					row.latest_direction === "outbound")
					? {
							id: row.latest_message_id,
							direction: row.latest_direction,
							createdAt: row.latest_created_at,
							storedAt: row.latest_updated_at ?? row.latest_created_at,
						}
					: null,
			previous:
				row.previous_message_id &&
				row.previous_message_created_at &&
				row.previous_last_message_at &&
				row.previous_classified_at
					? {
							conversationId: row.conversation_id,
							messageId: row.previous_message_id,
							messageCreatedAt: row.previous_message_created_at,
							lastMessageAt: row.previous_last_message_at,
							needsReply: row.previous_needs_reply === true,
							reason: row.previous_reason,
							model: row.previous_model,
							classifiedAt: row.previous_classified_at,
						}
					: null,
		}));
};

/** The latest `limit` messages of a conversation, oldest first. */
export const loadReplyTriageContext = async (
	admin: SupabaseClient<Database>,
	input: {
		readonly workspaceId: string;
		readonly conversationId: string;
		readonly limit: number;
	},
): Promise<readonly ReplyTriageContextMessage[]> => {
	const result = await untyped(admin)
		.from("messages")
		.select("id, direction, body, send_mode, media_type, created_at")
		.eq("workspace_id", input.workspaceId)
		.eq("conversation_id", input.conversationId)
		// System rows are neither side of the conversation.
		.in("direction", ["inbound", "outbound"])
		.order("created_at", { ascending: false })
		.order("id", { ascending: false })
		.limit(clampContextMessages(input.limit));
	if (result.error) {
		throw new Error(`load reply triage messages: ${result.error.message}`);
	}
	return (
		(result.data ?? []) as Array<{
			readonly id: string;
			readonly direction: string;
			readonly body: string | null;
			readonly send_mode: string | null;
			readonly media_type: string | null;
			readonly created_at: string;
		}>
	)
		.map((row) => ({
			id: row.id,
			direction: row.direction,
			body: row.body ?? "",
			sendMode: row.send_mode,
			mediaType: row.media_type,
			createdAt: row.created_at,
		}))
		.reverse();
};

export const saveConversationReplyTriage = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	rows: readonly ConversationReplyTriageWrite[],
): Promise<void> => {
	if (rows.length === 0) return;
	const classifiedAt = new Date().toISOString();
	const result = await untyped(admin)
		.from("conversation_reply_triage")
		.upsert(
			rows.map((row) => ({
				conversation_id: row.conversationId,
				workspace_id: workspaceId,
				message_id: row.messageId,
				message_created_at: row.messageCreatedAt,
				last_message_at: row.lastMessageAt,
				needs_reply: row.needsReply,
				reason: row.reason?.trim().slice(0, REASON_MAX_LENGTH) || null,
				model: row.model,
				classified_at: classifiedAt,
			})),
			{ onConflict: "conversation_id" },
		);
	if (result.error) {
		throw new Error(`save reply triage: ${result.error.message}`);
	}
};

const fetchReplyTriageRows = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationIds: readonly string[],
): Promise<Map<string, ConversationReplyTriageRow>> => {
	const byConversation = new Map<string, ConversationReplyTriageRow>();
	const ids = [...new Set(conversationIds.filter(Boolean))];
	if (ids.length === 0) return byConversation;
	const result = await untyped(admin)
		.from("conversation_reply_triage")
		.select(TRIAGE_COLUMNS)
		.eq("workspace_id", workspaceId)
		.in("conversation_id", ids);
	if (result.error) {
		throw Object.assign(new Error(result.error.message), {
			code: result.error.code,
		});
	}
	for (const row of (result.data ?? []) as TriageRow[]) {
		byConversation.set(row.conversation_id, mapTriage(row));
	}
	return byConversation;
};

let warnedTriageHydration = false;

/**
 * Inbox hydration: the stored answers for these conversations. Never throws;
 * an empty map when the table is missing or the read fails.
 */
export const fetchReplyTriageByConversation = async (
	admin: SupabaseClient<Database>,
	workspaceId: string,
	conversationIds: readonly string[],
): Promise<Map<string, ConversationReplyTriageRow>> => {
	try {
		return await fetchReplyTriageRows(admin, workspaceId, conversationIds);
	} catch (error) {
		// Additive migration may lag the deploy; triage never breaks inbox reads.
		// Warn once per process instead of on every list request.
		if (!warnedTriageHydration) {
			warnedTriageHydration = true;
			console.warn(
				"[reply-triage] hydration unavailable:",
				error instanceof Error ? error.message : String(error),
			);
		}
		return new Map();
	}
};

/** Domain shape for Conversation.replyTriage. */
export const toConversationReplyTriage = (
	row: ConversationReplyTriageRow | undefined,
): {
	readonly needsReply: boolean;
	readonly messageId: string;
	readonly messageCreatedAt: string;
	readonly reason: string | null;
	readonly classifiedAt: string;
} | null =>
	row
		? {
				needsReply: row.needsReply,
				messageId: row.messageId,
				messageCreatedAt: row.messageCreatedAt,
				reason: row.reason,
				classifiedAt: row.classifiedAt,
			}
		: null;
