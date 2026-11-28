// Inbox ordering for campaign (broadcast) sends.
//
// A campaign that sends to N contacts must not flood the top of the inbox
// with N conversations. The database keeps a dedicated sort key,
// conversations.inbox_sort_at (migration 20261128010000), that every message
// advances except a campaign send. With INBOX_SORT_KEY=inbox_sort_at the
// inbox lists conversations by that key; conversations without one (created
// by a campaign, nothing else yet) are listed after all others. A reply
// advances the key on arrival, so the conversation moves to the top.
//
// Keep isCampaignSendMessage in sync with app.is_campaign_send_message in the
// migration: the trigger and the client must agree on what a campaign send is.

/** client_message_id prefix written by campaign dispatch for each recipient. */
export const CAMPAIGN_RECIPIENT_CLIENT_MESSAGE_ID_PREFIX =
	"campaign-recipient:";

/** author_label written by campaign dispatch on every campaign message. */
export const CAMPAIGN_MESSAGE_AUTHOR_LABEL = "Campaign";

/**
 * Campaign messages created before this time may lack the recipient client
 * id (it shipped in v0.13.1, 2026-04-30), so they are recognised by their
 * "Campaign" author instead. Later messages need the client id: an operator
 * whose profile is named "Campaign" sends 1:1 messages with that author too.
 */
export const LEGACY_CAMPAIGN_AUTHOR_CUTOFF = "2026-05-15T00:00:00.000Z";

export type InboxCampaignSendCandidate = {
	readonly direction?: string | null;
	readonly authorLabel?: string | null;
	readonly sendMode?: string | null;
	readonly clientMessageId?: string | null;
	readonly createdAt?: string | null;
	readonly meta?: {
		readonly clientMessageId?: string;
		readonly client_message_id?: string;
	} | null;
};

const LEGACY_CAMPAIGN_AUTHOR_CUTOFF_MS = Date.parse(
	LEGACY_CAMPAIGN_AUTHOR_CUTOFF,
);

/**
 * True for an outbound message written by campaign dispatch.
 *
 * Current dispatch writes `client_message_id = "campaign-recipient:<id>"`.
 * Campaign messages created before LEGACY_CAMPAIGN_AUTHOR_CUTOFF are also
 * recognised by their `author_label = "Campaign"` template send. Inbox
 * composer template sends are 1:1 sends: they carry the operator's name and a
 * random client id, so they never match.
 */
export const isCampaignSendMessage = (
	message: InboxCampaignSendCandidate | null | undefined,
): boolean => {
	if (!message || message.direction !== "outbound") return false;
	const clientMessageId =
		message.clientMessageId ??
		message.meta?.clientMessageId ??
		message.meta?.client_message_id;
	if (
		typeof clientMessageId === "string" &&
		clientMessageId.startsWith(CAMPAIGN_RECIPIENT_CLIENT_MESSAGE_ID_PREFIX)
	) {
		return true;
	}
	const createdAt = message.createdAt ? Date.parse(message.createdAt) : NaN;
	return (
		message.authorLabel === CAMPAIGN_MESSAGE_AUTHOR_LABEL &&
		message.sendMode === "template" &&
		Number.isFinite(createdAt) &&
		createdAt < LEGACY_CAMPAIGN_AUTHOR_CUTOFF_MS
	);
};

/**
 * Inbox tier of a conversation.
 * - "legacy": the server did not send `inboxSortAt` (INBOX_SORT_KEY is off):
 *   order by lastMessageAt, exactly as before.
 * - "main": the conversation has inbox activity; order by inboxSortAt.
 * - "unsorted": no inbox activity yet (inboxSortAt is null, for example a
 *   conversation created by a campaign send); listed after every other
 *   conversation, ordered by lastMessageAt.
 */
export type InboxSortTier = "legacy" | "main" | "unsorted";

export type InboxSortKey = {
	readonly tier: InboxSortTier;
	/** The timestamp this conversation is ordered by within its tier. */
	readonly at: string;
};

export const resolveInboxSortKey = (conversation: {
	readonly lastMessageAt: string;
	readonly inboxSortAt?: string | null;
}): InboxSortKey => {
	if (conversation.inboxSortAt === undefined) {
		return { tier: "legacy", at: conversation.lastMessageAt };
	}
	if (conversation.inboxSortAt === null) {
		return { tier: "unsorted", at: conversation.lastMessageAt };
	}
	return { tier: "main", at: conversation.inboxSortAt };
};
