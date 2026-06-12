import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types";

export interface CtwaAttributionRow {
	readonly sourceId: string;
	readonly sourceType: string;
	readonly sourceUrl: string | null;
	readonly headline: string | null;
	readonly mediaType: string | null;
	readonly welcomeMessageText: string | null;
	readonly utmSource: string | null;
	readonly utmMedium: string | null;
	readonly utmCampaign: string | null;
	readonly utmContent: string | null;
	readonly utmTerm: string | null;
	readonly firstSeenAt: string;
	readonly lastSeenAt: string;
	readonly inboundMessages: number;
	readonly conversations: number;
	readonly contacts: number;
	readonly followUpReplies: number;
	readonly operatorReplies: number;
}

const daysAgoIso = (days: number): string =>
	new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

/**
 * BORD-847: Optional channel + explicit date-window filters for /insights.
 * `messages` HAS a `channel_id` column, so channel scoping is exact here.
 */
export interface CtwaAttributionQueryOptions {
	readonly channelId?: string;
	readonly fromIso?: string;
	readonly toIso?: string;
}

const asRecord = (value: unknown): Record<string, unknown> | null =>
	value && typeof value === "object" && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: null;

const asString = (value: unknown): string | null =>
	typeof value === "string" && value.trim().length > 0 ? value : null;

const toTimestamp = (value: unknown): number => {
	const raw = asString(value);
	if (!raw) return Number.NaN;
	const parsed = Date.parse(raw);
	return Number.isFinite(parsed) ? parsed : Number.NaN;
};

const fromRawReferral = (rawReferral: Record<string, unknown>) => {
	const welcome = asRecord(rawReferral.welcome_message);
	return {
		sourceType: asString(rawReferral.source_type),
		sourceId: asString(rawReferral.source_id),
		sourceUrl: asString(rawReferral.source_url),
		headline: asString(rawReferral.headline),
		body: asString(rawReferral.body),
		mediaType: asString(rawReferral.media_type),
		imageUrl: asString(rawReferral.image_url),
		welcomeMessageText: asString(welcome?.text),
		utm: {},
	};
};

const readReferralPayload = (payload: Record<string, unknown> | null) => {
	const normalized = asRecord(payload?.ctwaReferral);
	if (normalized) return normalized;
	const rawReferral = asRecord(payload?.referral);
	return rawReferral ? fromRawReferral(rawReferral) : null;
};

export const mapCtwaAttributionMessages = (
	rows: readonly Record<string, unknown>[],
): CtwaAttributionRow[] => {
	const inboundReferralRows = rows.filter((row) => {
		const payload = asRecord(row.payload);
		return row.direction === "inbound" && readReferralPayload(payload);
	});
	const messagesByConversation = new Map<string, Record<string, unknown>[]>();
	for (const row of rows) {
		const conversationId = asString(row.conversation_id);
		if (!conversationId) continue;
		messagesByConversation.set(conversationId, [
			...(messagesByConversation.get(conversationId) ?? []),
			row,
		]);
	}

	const grouped = new Map<
		string,
		{
			row: Omit<
				CtwaAttributionRow,
				| "inboundMessages"
				| "conversations"
				| "contacts"
				| "followUpReplies"
				| "operatorReplies"
			> & {
				inboundMessages: number;
				firstSeenAt: string;
				lastSeenAt: string;
			};
			conversationIds: Set<string>;
			contactIds: Set<string>;
			operatorReplyIds: Set<string>;
			followUpIds: Set<string>;
		}
	>();

	for (const row of inboundReferralRows) {
		const payload = asRecord(row.payload);
		const referral = readReferralPayload(payload);
		if (!referral) continue;
		const sourceId = asString(referral.sourceId) ?? "unknown";
		const sourceType = asString(referral.sourceType) ?? "unknown";
		const key = `${sourceType}:${sourceId}`;
		const createdAt = asString(row.created_at) ?? new Date(0).toISOString();
		const utm = asRecord(referral.utm);
		let entry = grouped.get(key);
		if (!entry) {
			entry = {
				row: {
					sourceId,
					sourceType,
					sourceUrl: asString(referral.sourceUrl),
					headline: asString(referral.headline),
					mediaType: asString(referral.mediaType),
					welcomeMessageText: asString(referral.welcomeMessageText),
					utmSource: asString(utm?.source),
					utmMedium: asString(utm?.medium),
					utmCampaign: asString(utm?.campaign),
					utmContent: asString(utm?.content),
					utmTerm: asString(utm?.term),
					firstSeenAt: createdAt,
					lastSeenAt: createdAt,
					inboundMessages: 0,
				},
				conversationIds: new Set(),
				contactIds: new Set(),
				operatorReplyIds: new Set(),
				followUpIds: new Set(),
			};
			grouped.set(key, entry);
		}
		const currentEntry = entry;
		currentEntry.row.inboundMessages += 1;
		if (createdAt < currentEntry.row.firstSeenAt)
			currentEntry.row.firstSeenAt = createdAt;
		if (createdAt > currentEntry.row.lastSeenAt)
			currentEntry.row.lastSeenAt = createdAt;
		const conversationId = asString(row.conversation_id);
		const contactId = asString(row.contact_id);
		if (conversationId) currentEntry.conversationIds.add(conversationId);
		if (contactId) currentEntry.contactIds.add(contactId);

		const referralTime = toTimestamp(row.created_at);
		for (const message of messagesByConversation.get(conversationId ?? "") ??
			[]) {
			const id = asString(message.id);
			if (!id) continue;
			const messageTime = toTimestamp(message.created_at);
			if (!Number.isFinite(messageTime) || messageTime <= referralTime)
				continue;
			if (message.direction === "inbound") currentEntry.followUpIds.add(id);
			if (message.direction === "outbound")
				currentEntry.operatorReplyIds.add(id);
		}
	}

	return [...grouped.values()]
		.map((entry) => ({
			...entry.row,
			conversations: entry.conversationIds.size,
			contacts: entry.contactIds.size,
			followUpReplies: entry.followUpIds.size,
			operatorReplies: entry.operatorReplyIds.size,
		}))
		.sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
};

export async function getCtwaAttributionBySource(
	// biome-ignore lint/suspicious/noExplicitAny: query reads JSONB fields from evolving message payloads.
	admin: SupabaseClient<Database> | SupabaseClient<any, any, any>,
	workspaceId: string,
	sinceDays: number,
	opts?: CtwaAttributionQueryOptions,
): Promise<CtwaAttributionRow[]> {
	try {
		// biome-ignore lint/suspicious/noExplicitAny: JSONB payload query and generated types lag.
		let query = (admin as any)
			.from("messages")
			.select(
				"id, workspace_id, conversation_id, contact_id, direction, created_at, payload",
			)
			.eq("workspace_id", workspaceId)
			.gte("created_at", opts?.fromIso ?? daysAgoIso(sinceDays));
		// BORD-847: messages HAS channel_id → scope CTWA attribution by channel.
		if (opts?.channelId) query = query.eq("channel_id", opts.channelId);
		if (opts?.toIso) query = query.lte("created_at", opts.toIso);
		const { data, error } = await query.limit(100000);
		if (error) {
			console.warn(
				`[ctwa-attribution] getCtwaAttributionBySource failed: ${error.message}`,
			);
			return [];
		}
		return mapCtwaAttributionMessages(
			(data ?? []) as Record<string, unknown>[],
		);
	} catch (error) {
		console.warn(
			`[ctwa-attribution] getCtwaAttributionBySource crashed: ${error instanceof Error ? error.message : String(error)}`,
		);
		return [];
	}
}
