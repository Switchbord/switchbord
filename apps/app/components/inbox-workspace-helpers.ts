// Pure, JSX-free helpers for the inbox workspace — extracted from
// inbox-workspace.tsx (phase 1 refactor, BORD-FCP). Everything here is plain
// TypeScript with no React dependency, so unit tests can import it without a
// DOM and the code stays out of the "use client" component module.
//
// NOTE: inbox-workspace.tsx re-exports this module's public surface, so
// existing importers (tests, sibling components) keep importing from
// "./inbox-workspace" unchanged — do not break that contract.

import type {
	Conversation,
	ConversationStatus,
	DeliveryStatus,
	Message,
} from "@repo/domain";
import {
	isCampaignSendMessage,
	isRobotPausedAt,
	resolveInboxSortKey,
} from "@repo/domain";
import { INITIAL_INBOX_PAGE_SIZE } from "@/lib/inbox-page-size";
import {
	buildMsnPopupNotification,
	canNotifyOperatorForConversation,
	type MsnPopupNotification,
} from "@/lib/msn-popup-notifications";
import type { InboxConversationTab } from "./inbox/conversation-tabs";
import { hasClientMessageId } from "./inbox/send-queue";

// ── AI draft types (from message_drafts table) ─────────────────────────────

export interface PendingDraft {
	readonly id: string;
	readonly conversation_id: string;
	readonly source: string;
	readonly agent_id?: string | null;
	readonly content: string;
	readonly proposed_at: string;
	readonly status: "pending" | "accepted" | "rejected";
	readonly metadata?: Record<string, unknown> | null;
	readonly inbound_message_id?: string | null;
	// First-class columns added by BORD-564:
	readonly route?: string | null;
	readonly intent?: string | null;
	readonly confidence?: number | null;
	readonly handoff_reason?: string | null;
}

export const getSelectedPendingDrafts = (
	pendingDrafts: readonly PendingDraft[],
	selectedConversationId: string | null | undefined,
): readonly PendingDraft[] =>
	selectedConversationId
		? pendingDrafts.filter(
				(draft) => draft.conversation_id === selectedConversationId,
			)
		: [];

export const normalizeDuplicateMessageBody = (body: string): string =>
	body.trim().replace(/\s+/g, " ").toLowerCase();

export const hasDuplicateOutboundMessageBody = (
	messages: readonly Message[],
	body: string,
): boolean => {
	const normalized = normalizeDuplicateMessageBody(body);
	if (!normalized) return false;
	return messages.some(
		(message) =>
			message.direction === "outbound" &&
			normalizeDuplicateMessageBody(message.body) === normalized,
	);
};

export const shouldClearDisappearedSeededDraft = (
	currentDraft: string,
	seededContent: string | null | undefined,
): boolean => Boolean(seededContent && currentDraft === seededContent);

/**
 * BORD-1001: does a Pause Robot transition clear the composer?
 *
 * The button path clears an UNTOUCHED AI seed (the composer holds only text the
 * agent put there, so Full STOP should leave it clean). The composer auto-pause
 * path passes `preserveComposer` because the operator is mid-keystroke — even a
 * byte-identical match against a seed is the operator's text now, and wiping it
 * is precisely the bug auto-pause exists to prevent.
 */
export const shouldClearComposerOnRobotPause = ({
	preserveComposer = false,
	currentDraft,
	seededContent,
	seedBody,
}: {
	readonly preserveComposer?: boolean;
	readonly currentDraft: string;
	readonly seededContent: string | null | undefined;
	readonly seedBody: string | null | undefined;
}): boolean => {
	if (preserveComposer) return false;
	return (
		shouldClearDisappearedSeededDraft(currentDraft, seededContent) ||
		Boolean(seedBody && currentDraft === seedBody)
	);
};

export const shouldClearStaleComposerSeed = ({
	currentDraft,
	latestMessage,
	messages = [],
	seed,
}: {
	readonly currentDraft: string;
	readonly latestMessage: Pick<
		Message,
		"body" | "direction" | "id" | "meta"
	> | null;
	readonly messages?: readonly Pick<
		Message,
		"body" | "direction" | "id" | "meta"
	>[];
	readonly seed: {
		readonly body: string;
		readonly inboundMessageId: string | null;
	} | null;
}): boolean => {
	if (!currentDraft.trim()) return false;
	const responderAlreadySent = messages.some(
		(message) =>
			message.direction === "outbound" &&
			(Boolean(message.meta?.aiGenerated) ||
				Boolean(message.meta?.sourceDraftId)) &&
			message.body === currentDraft,
	);
	if (responderAlreadySent) return true;
	if (!seed || currentDraft !== seed.body || !latestMessage) return false;
	if (
		latestMessage.direction === "outbound" &&
		(latestMessage.meta?.aiGenerated ||
			latestMessage.meta?.sourceDraftId ||
			normalizeDuplicateMessageBody(latestMessage.body) ===
				normalizeDuplicateMessageBody(seed.body))
	) {
		return true;
	}
	return (
		latestMessage.direction === "inbound" &&
		seed.inboundMessageId !== null &&
		latestMessage.id !== seed.inboundMessageId
	);
};

export const formatCurrency = (value: number) =>
	new Intl.NumberFormat("en-US", {
		style: "currency",
		currency: "USD",
		maximumFractionDigits: 0,
	}).format(value);

// SSR ships the first inbox page; the client must compare the initial
// payload against the SAME constant — see lib/inbox-page-size.ts (shared
// with the server page) for the full history and the exactly-full-page
// sentinel pitfall.
export { INITIAL_INBOX_PAGE_SIZE };

export const DEFAULT_INBOX_PAGE_SIZE = 250;
export const hasMoreInitialInboxConversations = (count: number): boolean =>
	count >= INITIAL_INBOX_PAGE_SIZE;
// Keyset (cursor) page size for client-driven "load more". Smaller than the
// broad refresh window because pages now append reliably via the
// (last_message_at, id) cursor instead of an offset that drifts under realtime
// reordering.
export const INBOX_KEYSET_PAGE_SIZE = 40;
// BORD-912/914 interaction: page-1 unread-overlay rows live BELOW the keyset
// frontier, so a later keyset page can consist entirely of rows we already
// hold. Virtuoso's endReached only re-arms when the list GROWS (the old
// IntersectionObserver sentinel re-fired while visible), so an all-duplicate
// page would stall load-more permanently. loadMoreConversations therefore
// chains up to this many pages until at least one unseen row arrives or the
// cursor is exhausted.
export const MAX_KEYSET_LOAD_MORE_CHAIN = 5;
export const pageContainsUnseenConversation = (
	loadedIds: ReadonlySet<string>,
	incoming: readonly { readonly id: string }[],
): boolean => incoming.some((conversation) => !loadedIds.has(conversation.id));
export const NO_TEMPLATE_VALUE = "__none__";

export type InboxConversationCursor = {
	/** Keyset value of the server order (inbox_sort_at in its main tier). */
	readonly lastMessageAt: string;
	readonly id: string;
	/**
	 * v0.18.205: the order the cursor belongs to. "main" / "unsorted" are the
	 * two tiers of the INBOX_SORT_KEY=inbox_sort_at order ("unsorted":
	 * conversations without inbox activity yet, listed after all others).
	 * Absent = the recency order. The server restarts the list when a cursor
	 * does not match the order it serves.
	 */
	readonly tier?: "main" | "unsorted";
};

type FrontierConversation = {
	readonly id: string;
	readonly lastMessageAt: string;
	readonly inboxSortAt?: string | null;
};

// The keyset frontier is the SMALLEST (last_message_at, id) pair across the
// currently-loaded conversations — the boundary the next page must continue
// after. We compute the minimum rather than taking the last rendered row
// because the list is displayed in inbox-priority order (pinned/unread first),
// not strictly by last_message_at, so the visually-last row is not necessarily
// the oldest. Ordering matches the server: last_message_at DESC, then id DESC,
// so "smallest" = oldest timestamp, then lexicographically smallest id.
//
// v0.18.205: when rows carry inboxSortAt (INBOX_SORT_KEY=inbox_sort_at) the
// server's main tier is ordered by it, so the frontier uses it too and is
// tagged with that order. Rows without inbox activity yet (inboxSortAt null)
// are paged in a separate tier and never count.
export const deriveConversationCursorFrontier = (
	conversations: readonly FrontierConversation[],
): InboxConversationCursor | null => {
	let frontier: InboxConversationCursor | null = null;
	for (const conversation of conversations) {
		const sortKey = resolveInboxSortKey(conversation);
		if (sortKey.tier === "unsorted") continue;
		if (!sortKey.at) continue;
		if (
			frontier === null ||
			sortKey.at < frontier.lastMessageAt ||
			(sortKey.at === frontier.lastMessageAt && conversation.id < frontier.id)
		) {
			frontier =
				sortKey.tier === "main"
					? { lastMessageAt: sortKey.at, id: conversation.id, tier: "main" }
					: { lastMessageAt: sortKey.at, id: conversation.id };
		}
	}
	return frontier;
};

/**
 * v0.18.205: the local fields a 1:1 send changes before the server confirms
 * it. The send is inbox activity, so the sort key advances with it when the
 * server orders by inboxSortAt; otherwise only lastMessageAt changes, as
 * before.
 */
export const withLocalInboxActivity = (
	conversation: Pick<Conversation, "inboxSortAt">,
	at: string,
): Pick<Conversation, "lastMessageAt" | "inboxSortAt"> =>
	conversation.inboxSortAt === undefined
		? { lastMessageAt: at }
		: { lastMessageAt: at, inboxSortAt: at };

const toTimestamp = (value: string | null | undefined) => {
	if (!value) return 0;
	const timestamp = new Date(value).getTime();
	return Number.isNaN(timestamp) ? 0 : timestamp;
};

type ConversationUnreadSnapshot = {
	readonly status?: ConversationStatus;
	readonly unreadCount?: number | null;
};

type ConversationSelectionSnapshot = {
	readonly id: string;
};

type ConversationGroupFilterSnapshot = ConversationSelectionSnapshot & {
	readonly isGroup?: boolean;
};

export const getInboxVisibleConversations = <
	TConversation extends ConversationGroupFilterSnapshot,
>(
	conversations: readonly TConversation[],
	filters: { readonly groupsOnly?: boolean },
): TConversation[] => {
	if (!filters.groupsOnly) return [...conversations];
	return conversations.filter((conversation) => conversation.isGroup === true);
};

export const resolveSelectedConversationAfterFilterChange = <
	TConversation extends ConversationSelectionSnapshot,
>({
	selectedId,
	visibleConversations,
}: {
	readonly selectedId: string;
	readonly visibleConversations: readonly TConversation[];
}): string => {
	if (!selectedId) return selectedId;
	if (
		visibleConversations.some((conversation) => conversation.id === selectedId)
	) {
		return selectedId;
	}
	return visibleConversations[0]?.id ?? "";
};

export const deriveInboxTitleUnreadCount = (
	conversations: readonly ConversationUnreadSnapshot[],
): number =>
	conversations.reduce((sum, conversation) => {
		if (conversation.status === "resolved") {
			return sum;
		}
		return sum + (conversation.unreadCount ?? 0);
	}, 0);

export const resolveInboxSelectedConversation = <
	TConversation extends ConversationSelectionSnapshot,
>(
	allConversations: readonly TConversation[],
	visibleConversations: readonly TConversation[],
	selectedId: string,
	options: { readonly requireVisible?: boolean } = {},
): TConversation | null => {
	if (!selectedId) return null;
	if (options.requireVisible) {
		return (
			visibleConversations.find(
				(conversation) => conversation.id === selectedId,
			) ?? null
		);
	}
	return (
		allConversations.find((conversation) => conversation.id === selectedId) ??
		visibleConversations.find(
			(conversation) => conversation.id === selectedId,
		) ??
		null
	);
};

type InboxConversationTabCopy = {
	readonly conversationFallbackName: string;
	readonly groupFallbackName: string;
	readonly participantCount: (count: number) => string;
};

export const getInboxConversationTabTitle = (
	conversation: Conversation,
	copy: Pick<
		InboxConversationTabCopy,
		"conversationFallbackName" | "groupFallbackName"
	>,
) => {
	if (conversation.isGroup) {
		return (
			conversation.group?.name ?? conversation.subject ?? copy.groupFallbackName
		);
	}
	return (
		conversation.contact.name ||
		conversation.subject ||
		copy.conversationFallbackName
	);
};

export const getInboxConversationTabSubtitle = (
	conversation: Conversation,
	copy: Pick<InboxConversationTabCopy, "participantCount">,
) => {
	if (conversation.isGroup) {
		const participantCount = conversation.group?.participantCount;
		return typeof participantCount === "number"
			? copy.participantCount(participantCount)
			: (conversation.group?.id ?? null);
	}
	return conversation.contact.phoneNumber || conversation.subject || null;
};

export const buildInboxConversationTab = (
	conversation: Conversation,
	copy: InboxConversationTabCopy,
): InboxConversationTab => ({
	id: conversation.id,
	title: getInboxConversationTabTitle(conversation, copy),
	subtitle: getInboxConversationTabSubtitle(conversation, copy),
});

export const mergeMessagesPreservingLocal = (
	current: readonly Message[],
	incoming: readonly Message[],
): Message[] => {
	// BORD-521: list refreshes now carry only the latest message per
	// conversation. The merge must be additive — start from `current` and
	// fold in `incoming` so cached threads do not visibly collapse to a
	// single bubble during aggregate top-page refreshes. Incoming rows
	// still win on id collision so server-side status mutations land,
	// and `local-*` optimistic rows are reconciled against incoming
	// rows that carry their `clientMessageId`.
	const incomingById = new Map(
		incoming.map((message) => [message.id, message] as const),
	);
	const merged: Message[] = [];
	const seenIds = new Set<string>();

	for (const existing of current) {
		if (existing.id.startsWith("local-")) {
			const replacement = incoming.find((message) =>
				hasClientMessageId(message, existing.id),
			);
			if (replacement) {
				merged.push(replacement);
				seenIds.add(replacement.id);
				continue;
			}
			merged.push(existing);
			continue;
		}
		const incomingMatch = incomingById.get(existing.id);
		merged.push(incomingMatch ?? existing);
		seenIds.add(existing.id);
	}

	for (const message of incoming) {
		if (!seenIds.has(message.id)) {
			merged.push(message);
			seenIds.add(message.id);
		}
	}

	return merged.sort(
		(a, b) => toTimestamp(a.createdAt) - toTimestamp(b.createdAt),
	);
};

// Thread rows created before `before`, except unsent `local-*` rows. Used
// when the cache replaces a conversation's history with its latest window.
export const dropMessagesBefore = (
	messages: readonly Message[],
	before: string,
): readonly Message[] => {
	const cutoff = toTimestamp(before);
	const kept = messages.filter(
		(message) =>
			message.id.startsWith("local-") ||
			toTimestamp(message.createdAt) >= cutoff,
	);
	return kept.length === messages.length ? messages : kept;
};

export const resolveSelectedThreadMessages = ({
	cacheEnabled,
	liveQueryEnabled,
	liveConversationId,
	selectedConversationId,
	liveMessages,
	selectedMessages,
}: {
	readonly cacheEnabled: boolean;
	readonly liveQueryEnabled: boolean;
	readonly liveConversationId: string | null | undefined;
	readonly selectedConversationId: string | null | undefined;
	readonly liveMessages: readonly Message[];
	readonly selectedMessages: readonly Message[];
}): readonly Message[] => {
	const shouldReadLiveCache = cacheEnabled || liveQueryEnabled;
	if (!shouldReadLiveCache) return selectedMessages;
	if (
		!selectedConversationId ||
		liveConversationId !== selectedConversationId
	) {
		return selectedMessages;
	}
	if (liveMessages.length === 0) return selectedMessages;
	if (selectedMessages.length === 0) return liveMessages;
	// The live IndexedDB/Dexie thread can be stale when the realtime→cache
	// bridge is disabled or lagging. Overlay the selected React-state rows so
	// optimistic sends and realtime-applied inbound messages stay visible while
	// still using the warm cache for already-loaded history.
	return mergeMessagesPreservingLocal(liveMessages, selectedMessages);
};

const conversationRowFieldsEqual = (a: Conversation, b: Conversation) => {
	if (a === b) return true;
	if (
		a.id !== b.id ||
		a.lastMessageAt !== b.lastMessageAt ||
		a.inboxSortAt !== b.inboxSortAt ||
		a.unreadCount !== b.unreadCount ||
		a.assignmentStatus !== b.assignmentStatus ||
		a.archivedAt !== b.archivedAt ||
		a.closedAt !== b.closedAt ||
		a.pinnedAt !== b.pinnedAt ||
		a.mutedUntil !== b.mutedUntil ||
		a.robotPausedUntil !== b.robotPausedUntil ||
		a.subject !== b.subject ||
		a.serviceWindowState !== b.serviceWindowState ||
		a.isGroup !== b.isGroup ||
		a.group?.id !== b.group?.id ||
		a.group?.name !== b.group?.name ||
		a.group?.participantCount !== b.group?.participantCount ||
		a.slaDeadline !== b.slaDeadline ||
		a.slaBreached !== b.slaBreached ||
		a.slaFirstResponseAt !== b.slaFirstResponseAt ||
		a.review?.id !== b.review?.id ||
		a.review?.assignedAt !== b.review?.assignedAt ||
		a.review?.closedAt !== b.review?.closedAt ||
		a.review?.noteId !== b.review?.noteId ||
		a.gbAgentDraft?.id !== b.gbAgentDraft?.id ||
		a.gbAgentDraft?.status !== b.gbAgentDraft?.status ||
		a.gbAgentDraft?.proposedAt !== b.gbAgentDraft?.proposedAt ||
		a.replyTriage?.needsReply !== b.replyTriage?.needsReply ||
		a.replyTriage?.messageId !== b.replyTriage?.messageId ||
		a.replyTriage?.reason !== b.replyTriage?.reason ||
		a.campaign?.id !== b.campaign?.id ||
		a.campaign?.name !== b.campaign?.name ||
		a.attribution?.sourceType !== b.attribution?.sourceType ||
		a.attribution?.sourceId !== b.attribution?.sourceId ||
		a.clientContext?.campaignRecipientId !==
			b.clientContext?.campaignRecipientId ||
		a.clientContext?.snapshotAt !== b.clientContext?.snapshotAt ||
		JSON.stringify(a.contactContextRows ?? null) !==
			JSON.stringify(b.contactContextRows ?? null)
	) {
		return false;
	}
	if (
		JSON.stringify(a.activeFlags ?? null) !==
		JSON.stringify(b.activeFlags ?? null)
	) {
		return false;
	}
	if (
		a.contact?.id !== b.contact?.id ||
		a.contact?.name !== b.contact?.name ||
		a.contact?.phoneNumber !== b.contact?.phoneNumber ||
		a.contact?.lastSeenAt !== b.contact?.lastSeenAt
	) {
		return false;
	}
	const aAssigneeIds =
		a.assignees?.map((operator) => operator.id).join("|") ?? "";
	const bAssigneeIds =
		b.assignees?.map((operator) => operator.id).join("|") ?? "";
	if (aAssigneeIds !== bAssigneeIds) return false;
	const aAssigneeNames =
		a.assignees?.map((operator) => operator.name).join("|") ?? "";
	const bAssigneeNames =
		b.assignees?.map((operator) => operator.name).join("|") ?? "";
	if (aAssigneeNames !== bAssigneeNames) return false;
	const aTagIds = a.tags.map((tag) => tag.id).join("|");
	const bTagIds = b.tags.map((tag) => tag.id).join("|");
	if (aTagIds !== bTagIds) return false;
	const aTagLabels = a.tags.map((tag) => tag.label).join("|");
	const bTagLabels = b.tags.map((tag) => tag.label).join("|");
	if (aTagLabels !== bTagLabels) return false;
	const aMessageIds = a.messages.map((message) => message.id).join("|");
	const bMessageIds = b.messages.map((message) => message.id).join("|");
	if (aMessageIds !== bMessageIds) return false;
	return a.messages.every((message, index) => {
		const next = b.messages[index];
		return (
			next &&
			message.id === next.id &&
			message.body === next.body &&
			message.deliveryStatus === next.deliveryStatus &&
			message.direction === next.direction &&
			message.sendMode === next.sendMode &&
			message.authorLabel === next.authorLabel &&
			message.createdAt === next.createdAt &&
			message.providerMessageId === next.providerMessageId &&
			message.templateName === next.templateName &&
			message.meta?.errorCode === next.meta?.errorCode &&
			message.meta?.interactiveReplyId === next.meta?.interactiveReplyId &&
			message.meta?.interactiveReplyTitle ===
				next.meta?.interactiveReplyTitle &&
			message.meta?.interactiveReplyDescription ===
				next.meta?.interactiveReplyDescription &&
			message.meta?.templateHeaderMediaId ===
				next.meta?.templateHeaderMediaId &&
			JSON.stringify(message.meta?.templateButtons ?? null) ===
				JSON.stringify(next.meta?.templateButtons ?? null) &&
			message.meta?.mediaType === next.meta?.mediaType &&
			message.meta?.clientMessageId === next.meta?.clientMessageId &&
			message.meta?.client_message_id === next.meta?.client_message_id &&
			message.meta?.sourceDraftId === next.meta?.sourceDraftId &&
			message.meta?.aiGenerated === next.meta?.aiGenerated &&
			message.meta?.replyKind === next.meta?.replyKind &&
			message.meta?.flowResponseParseError ===
				next.meta?.flowResponseParseError &&
			JSON.stringify(message.meta?.flowResponseRedacted ?? null) ===
				JSON.stringify(next.meta?.flowResponseRedacted ?? null) &&
			message.media?.type === next.media?.type &&
			message.media?.url === next.media?.url &&
			message.media?.s3Key === next.media?.s3Key &&
			message.media?.mimeType === next.media?.mimeType &&
			message.media?.sha256 === next.media?.sha256 &&
			message.media?.caption === next.media?.caption &&
			message.media?.filename === next.media?.filename &&
			message.media?.sizeBytes === next.media?.sizeBytes
		);
	});
};

export const shouldRefreshSelectedConversation = ({
	conversation,
	lastHydratedAt,
	now,
	freshnessMs,
}: {
	readonly conversation: Conversation | null;
	readonly lastHydratedAt: number;
	readonly now: number;
	readonly freshnessMs: number;
}) => {
	if (!conversation) return false;
	// BORD-521 list rows intentionally carry only the latest message preview.
	// A freshly SSR-loaded selected thread with <=1 message therefore still
	// needs a direct getConversationById hydration pass so the detail pane does
	// not look like the customer's whole history collapsed to one bubble.
	if (conversation.messages.length <= 1) return true;
	return now - lastHydratedAt >= freshnessMs;
};

export const shouldRequestSelectedConversationDetail = ({
	requestedConversationIds,
	selectedConversationId,
}: {
	readonly requestedConversationIds: readonly string[];
	readonly selectedConversationId: string | null | undefined;
}) =>
	requestedConversationIds.length === 1 &&
	selectedConversationId === requestedConversationIds[0];

/**
 * Apply the broad-list-refresh result to the current in-memory conversations
 * while preserving hydrated-only fields the list path drops AND retaining
 * keyset-paged-in conversations that fall outside the refresh window.
 *
 * `listConversationsKeyset` returns list rows that intentionally omit
 * `clientContext` / `contactContextRows` (undefined, to keep GB/Travio PII and
 * workspace-defined contact attributes out of the list path and inbox cache)
 * and carry only the latest message preview. A naive replace would therefore
 * wipe the selected thread's hydrated travel/custom-field context and full
 * message history a few seconds after they loaded, on any realtime/idle/filter-
 * driven broad refresh. This mirrors `mergeConversations`: an `undefined`
 * incoming hydrated-only field means "keep what we already had"; richer cached
 * message history is never regressed.
 *
 * BORD-913 ("paged-in conversations vanish on the next realtime tick"): the
 * broad refresh only re-fetches the TOP page of the list, so any conversation
 * the operator paged in via keyset load-more is invisible to it. Collapsing
 * local state to `refreshed` alone silently dropped those rows on every
 * realtime-triggered refresh. Instead, rows from `current` that are strictly
 * OLDER than the refreshed page's keyset frontier (same ordering as
 * `deriveConversationCursorFrontier`: oldest lastMessageAt, ties broken by
 * lexicographically smaller id) are appended — their absence from `refreshed`
 * is a window artifact, not a server-intentional removal. Rows at-or-above the
 * frontier that are missing from `refreshed` WERE intentionally dropped
 * (archived, filtered out) and stay dropped.
 *
 * Server-filter changes are safe with the union: appended rows from a
 * previous filter view may not match the new server filter, but the sidebar
 * re-applies assignee/label/group/section filters client-side on every
 * render, so non-matching survivors are hidden rather than shown. Archived
 * rows below the frontier are likewise routed to the Archive section
 * client-side.
 */
export const applyBroadRefreshPreservation = (
	current: Conversation[],
	refreshed: Conversation[],
): Conversation[] => {
	if (current.length === 0) return refreshed;
	// A broad refresh returning zero rows carries no frontier and therefore no
	// information about which loaded rows are still valid; treating it as
	// authoritative would wipe every paged-in conversation. Keep current state.
	if (refreshed.length === 0) return current;
	const existingById = new Map(current.map((c) => [c.id, c]));
	const merged = refreshed.map((c) => {
		const existing = existingById.get(c.id);
		const cachedMessages = existing?.messages;
		const preserveMessages = Boolean(
			cachedMessages && cachedMessages.length > c.messages.length,
		);
		const preserveClientContext =
			c.clientContext === undefined && existing?.clientContext != null;
		const preserveContactContextRows =
			c.contactContextRows === undefined &&
			existing?.contactContextRows != null;
		const preserveActiveFlags =
			c.activeFlags === undefined && existing?.activeFlags !== undefined;
		const preserveReplyTriage =
			c.replyTriage === undefined && existing?.replyTriage !== undefined;
		// BORD-1001: sticky Pause Robot on the BROAD refresh path too. This
		// mirrors the mergeConversations guard (see its comment): when local is
		// actively paused and the incoming broad-list row is less-paused
		// (undefined / null / expired), keep the local pause. Composer
		// auto-pause makes optimistic Full STOP fire on a keystroke rather than
		// only on a deliberate click, so an in-flight broad refresh started
		// BEFORE the pause is now overwhelmingly likely to land after it — and
		// without this guard it flips the header back to un-paused while the DB
		// row is (or is about to be) paused. A newer authoritative pause from
		// the server still wins.
		const preserveRobotPause =
			isRobotPausedAt(existing?.robotPausedUntil) &&
			!isRobotPausedAt(c.robotPausedUntil);
		if (
			!preserveMessages &&
			!preserveClientContext &&
			!preserveContactContextRows &&
			!preserveActiveFlags &&
			!preserveReplyTriage &&
			!preserveRobotPause
		) {
			return c;
		}
		return {
			...c,
			...(preserveMessages ? { messages: cachedMessages as Message[] } : {}),
			...(preserveClientContext
				? { clientContext: existing?.clientContext }
				: {}),
			...(preserveContactContextRows
				? { contactContextRows: existing?.contactContextRows }
				: {}),
			...(preserveActiveFlags ? { activeFlags: existing?.activeFlags } : {}),
			...(preserveReplyTriage ? { replyTriage: existing?.replyTriage } : {}),
			...(preserveRobotPause
				? { robotPausedUntil: existing?.robotPausedUntil ?? null }
				: {}),
		};
	});
	// Re-append paged-in rows that sort strictly below the refreshed page's
	// keyset frontier, deduped by id and in their original relative order.
	//
	// v0.18.205 (INBOX_SORT_KEY=inbox_sort_at): rows without inbox activity
	// yet are paged in the server's second tier, so a first-page refresh
	// cannot prove them removed: they are kept. A refreshed page with no
	// main-tier rows has no frontier at all, so nothing is dropped.
	const sortKeyOrder = refreshed.some(
		(conversation) => conversation.inboxSortAt !== undefined,
	);
	const frontier = deriveConversationCursorFrontier(refreshed);
	if (frontier === null && !sortKeyOrder) return merged;
	const seenIds = new Set(merged.map((c) => c.id));
	for (const conversation of current) {
		if (seenIds.has(conversation.id)) continue;
		const sortKey = resolveInboxSortKey(conversation);
		if (frontier === null || sortKey.tier === "unsorted") {
			seenIds.add(conversation.id);
			merged.push(conversation);
			continue;
		}
		// A row with an empty/missing lastMessageAt cannot be proven to lie
		// below the frontier (it never participates in keyset ordering), so we
		// defer to the server-authoritative refresh and drop it.
		if (!sortKey.at) continue;
		const belowFrontier =
			sortKey.at < frontier.lastMessageAt ||
			(sortKey.at === frontier.lastMessageAt && conversation.id < frontier.id);
		if (!belowFrontier) continue;
		seenIds.add(conversation.id);
		merged.push(conversation);
	}
	return merged;
};

export const mergeConversations = (
	current: Conversation[],
	incoming: Conversation[],
): Conversation[] => {
	if (incoming.length === 0) {
		return current;
	}

	const incomingById = new Map(
		incoming.map((conversation) => [conversation.id, conversation]),
	);
	const existingIds = new Set(current.map((conversation) => conversation.id));

	let mutated = false;
	const merged = current.map((conversation) => {
		const next = incomingById.get(conversation.id);
		if (!next) {
			return conversation;
		}
		const rawMerged = mergeMessagesPreservingLocal(
			conversation.messages,
			next.messages,
		);
		// Safety: never regress a hydrated thread to fewer messages
		const messages =
			rawMerged.length >= conversation.messages.length
				? rawMerged
				: conversation.messages;
		// Preserve hydrated-only fields that the list path leaves undefined.
		// listConversations intentionally omits clientContext and contactContextRows
		// to avoid persisting sensitive detail data in the inbox cache and so the
		// reducer can distinguish a list refresh (undefined → keep what we had) from
		// an authoritative direct-hydration null (server-side data deleted or never
		// existed → clear the bio card). Mirror the messages-safety guard above.
		const clientContext =
			next.clientContext === undefined
				? conversation.clientContext
				: next.clientContext;
		const contactContextRows =
			next.contactContextRows === undefined
				? conversation.contactContextRows
				: next.contactContextRows;
		// List, envelope, cache, and direct-hydration paths can all merge into
		// this reducer. Undefined means an older/cache payload did not know about
		// flags; it must not erase a known active flag. An explicit [] remains
		// authoritative (including the optimistic Unflag action).
		const activeFlags =
			next.activeFlags === undefined
				? conversation.activeFlags
				: next.activeFlags;
		// Same rule for the needs-a-reply triage: undefined = the payload did
		// not carry it (keep), null = no answer stored (authoritative).
		const replyTriage =
			next.replyTriage === undefined
				? conversation.replyTriage
				: next.replyTriage;
		// BORD-998: sticky Pause Robot. Undefined means the payload did not know
		// about the field (keep current). Additionally, when local is actively
		// paused and the incoming envelope is less-paused (null/expired), prefer
		// the local pause — optimistic Full STOP must not be clobbered by a
		// concurrent list/envelope refresh raced right after pause click. A
		// newer/authoritative timed or infinite pause from the server still wins.
		let robotPausedUntil =
			next.robotPausedUntil === undefined
				? conversation.robotPausedUntil
				: next.robotPausedUntil;
		if (
			isRobotPausedAt(conversation.robotPausedUntil) &&
			!isRobotPausedAt(robotPausedUntil)
		) {
			robotPausedUntil = conversation.robotPausedUntil;
		}
		// v0.18.205: inboxSortAt is taken from the incoming row as is. The server
		// sends it on every conversation payload while INBOX_SORT_KEY is on, so
		// a payload without it means the server orders by recency again
		// (fallback or rollback): the stale key must go with it.
		const candidate: Conversation = {
			...next,
			messages,
			clientContext,
			contactContextRows,
			activeFlags,
			replyTriage,
			robotPausedUntil,
		};
		// BORD-522: keep the existing object reference when the merged row is
		// structurally equal to the prior one. List-row components memoized
		// on conversation identity then skip re-rendering on realtime events
		// that don't actually change the row (e.g. status updates for an
		// outbound message in an off-screen thread). The deep comparison is
		// scoped to the fields the list row actually renders, so this is
		// cheaper than the React reconciliation it prevents.
		if (conversationRowFieldsEqual(conversation, candidate)) {
			return conversation;
		}
		mutated = true;
		return candidate;
	});

	for (const conversation of incoming) {
		if (!existingIds.has(conversation.id)) {
			merged.push(conversation);
			mutated = true;
		}
	}

	if (!mutated) {
		// Preserve `current` reference so React state setters bail out via
		// Object.is equality and skip the parent render entirely.
		return current;
	}

	return merged.sort(
		(a, b) => toTimestamp(b.lastMessageAt) - toTimestamp(a.lastMessageAt),
	);
};

type InboxConversationFetch = typeof fetch;

type InboundNotificationHandler = (
	conversationId: string | null,
	notification?: MsnPopupNotification | null,
) => void;

type RealtimeMessageRecord = Record<string, unknown>;

export const getConversationIdFromMessageRecord = (
	record: Record<string, unknown>,
) =>
	typeof record.conversation_id === "string"
		? record.conversation_id
		: typeof record.conversationId === "string"
			? record.conversationId
			: null;

const getMessageIdFromRealtimeRecord = (record: Record<string, unknown>) =>
	typeof record.id === "string"
		? record.id
		: typeof record.messageId === "string"
			? record.messageId
			: typeof record.message_id === "string"
				? record.message_id
				: null;

const buildNotificationFromMessageRecord = (
	record: Record<string, unknown>,
	conversation: Conversation,
) =>
	buildMsnPopupNotification({
		...conversation,
		lastMessageAt:
			typeof record.created_at === "string"
				? record.created_at
				: conversation.lastMessageAt,
		messages: [
			...conversation.messages,
			{
				id: typeof record.id === "string" ? record.id : crypto.randomUUID(),
				direction: "inbound",
				deliveryStatus: "delivered",
				authorLabel: conversation.contact.name,
				body:
					typeof record.body === "string" ? record.body : "New inbound message",
				createdAt:
					typeof record.created_at === "string"
						? record.created_at
						: new Date().toISOString(),
			},
		],
	});

const getStringField = (
	record: RealtimeMessageRecord,
	key: string,
	alternateKey?: string,
) => {
	const value =
		record[key] ?? (alternateKey ? record[alternateKey] : undefined);
	return typeof value === "string" ? value : null;
};

const isDeliveryStatus = (value: string | null): value is DeliveryStatus =>
	value === "draft" ||
	value === "queued" ||
	value === "accepted" ||
	value === "sent" ||
	value === "delivered" ||
	value === "read" ||
	value === "failed";

const getDeliveryStatusFromRealtimeRecord = (
	record: RealtimeMessageRecord,
): DeliveryStatus | null => {
	const status =
		getStringField(record, "delivery_status", "deliveryStatus") ??
		getStringField(record, "status", "messageStatus") ??
		getStringField(record, "message_status");
	return isDeliveryStatus(status) ? status : null;
};

export const buildMessageFromRealtimeRecord = (
	record: RealtimeMessageRecord,
	conversation?: Conversation | null,
): Message | null => {
	const id = getMessageIdFromRealtimeRecord(record);
	const direction = getStringField(record, "direction");
	if (!id || (direction !== "inbound" && direction !== "outbound")) {
		return null;
	}

	const deliveryStatus = getDeliveryStatusFromRealtimeRecord(record);
	const sendMode = getStringField(record, "send_mode", "sendMode");
	const clientMessageId = getStringField(
		record,
		"client_message_id",
		"clientMessageId",
	);
	// Reaction + threaded-reply meta. The broadcast builders
	// (webhook.ts buildScopedInboundMessagePayload / impl.ts) carry these so a
	// reaction or quoted reply arriving via realtime folds into a badge / renders
	// its quote immediately, instead of showing a bare "[reaction]" bubble (or a
	// quote-less reply) until the debounced HTTP refresh lands.
	const reactionTargetProviderMessageId = getStringField(
		record,
		"reactionTargetProviderMessageId",
		"reaction_target_provider_message_id",
	);
	const reactionEmoji = getStringField(
		record,
		"reactionEmoji",
		"reaction_emoji",
	);
	const quotedProviderMessageId = getStringField(
		record,
		"quotedProviderMessageId",
		"quoted_provider_message_id",
	);
	const sourceDraftId = getStringField(
		record,
		"sourceDraftId",
		"source_draft_id",
	);
	const authorLabel = getStringField(record, "author_label", "authorLabel");
	const aiGenerated =
		direction === "outbound" &&
		(Boolean(sourceDraftId) || authorLabel === "GB Agent");
	const replyKind = getStringField(record, "replyKind", "reply_kind");
	const interactiveReplyId =
		getStringField(record, "interactiveReplyId", "interactive_reply_id") ??
		getStringField(record, "buttonId", "button_id");
	const interactiveReplyTitle =
		getStringField(
			record,
			"interactiveReplyTitle",
			"interactive_reply_title",
		) ?? getStringField(record, "buttonTitle", "button_title");
	const interactiveReplyDescription =
		getStringField(
			record,
			"interactiveReplyDescription",
			"interactive_reply_description",
		) ?? getStringField(record, "buttonDescription", "button_description");
	const messageType = getStringField(record, "messageType", "message_type");
	const unsupportedRecord =
		record.unsupported &&
		typeof record.unsupported === "object" &&
		!Array.isArray(record.unsupported)
			? (record.unsupported as Record<string, unknown>)
			: null;
	const unsupportedInfo =
		unsupportedRecord || messageType === "unsupported"
			? {
					type:
						typeof unsupportedRecord?.type === "string"
							? unsupportedRecord.type
							: undefined,
					code:
						typeof unsupportedRecord?.code === "number"
							? unsupportedRecord.code
							: undefined,
					details:
						typeof unsupportedRecord?.details === "string"
							? unsupportedRecord.details
							: undefined,
				}
			: undefined;
	const metaDraft: {
		-readonly [K in keyof NonNullable<Message["meta"]>]?: NonNullable<
			Message["meta"]
		>[K];
	} = {};
	if (clientMessageId) {
		metaDraft.clientMessageId = clientMessageId;
		metaDraft.client_message_id = clientMessageId;
	}
	if (sourceDraftId) {
		metaDraft.sourceDraftId = sourceDraftId;
	}
	if (aiGenerated) {
		metaDraft.aiGenerated = true;
	}
	if (reactionTargetProviderMessageId) {
		metaDraft.reactionTargetProviderMessageId = reactionTargetProviderMessageId;
	}
	// Empty-string emoji is meaningful (reaction removed) — preserve it;
	// getStringField returns null only when the field is absent.
	if (reactionEmoji !== null) {
		metaDraft.reactionEmoji = reactionEmoji;
	}
	if (quotedProviderMessageId) {
		metaDraft.quotedProviderMessageId = quotedProviderMessageId;
	}
	if (
		replyKind === "interactive_button" ||
		replyKind === "interactive_list" ||
		replyKind === "interactive_flow" ||
		replyKind === "template_button"
	) {
		metaDraft.replyKind = replyKind;
	}
	if (interactiveReplyId) {
		metaDraft.interactiveReplyId = interactiveReplyId;
	}
	if (interactiveReplyTitle) {
		metaDraft.interactiveReplyTitle = interactiveReplyTitle;
	}
	if (interactiveReplyDescription) {
		metaDraft.interactiveReplyDescription = interactiveReplyDescription;
	}
	if (messageType) {
		metaDraft.mediaType = messageType;
	}
	if (unsupportedInfo) {
		metaDraft.unsupported = unsupportedInfo;
	}
	const meta =
		Object.keys(metaDraft).length > 0
			? (metaDraft as NonNullable<Message["meta"]>)
			: undefined;
	return {
		id,
		direction,
		deliveryStatus:
			deliveryStatus ?? (direction === "inbound" ? "delivered" : "sent"),
		sendMode:
			sendMode === "template" ||
			sendMode === "media" ||
			sendMode === "freeform" ||
			sendMode === "interactive"
				? sendMode
				: undefined,
		authorLabel:
			authorLabel ||
			(direction === "inbound"
				? (conversation?.contact.name ?? "Customer")
				: "Operator"),
		body: getStringField(record, "body") ?? "",
		createdAt:
			getStringField(record, "created_at", "createdAt") ??
			new Date().toISOString(),
		providerMessageId:
			getStringField(record, "provider_message_id", "providerMessageId") ??
			undefined,
		templateName:
			getStringField(record, "template_name", "templateName") ?? undefined,
		meta,
	};
};

const getRealtimeStatusMessage = (
	conversations: readonly Conversation[],
	conversationId: string,
	messageId: string,
): Message | null => {
	for (const conversation of conversations) {
		if (conversation.id !== conversationId) continue;
		return (
			conversation.messages.find((message) => message.id === messageId) ?? null
		);
	}
	return null;
};

export const applyRealtimeStatusToConversations = ({
	conversations,
	payload,
	selectedConversationId,
}: {
	readonly conversations: readonly Conversation[];
	readonly payload: RealtimeMessageRecord;
	readonly selectedConversationId: string | null;
}): Conversation[] => {
	const conversationId = getConversationIdFromMessageRecord(payload);
	const messageId = getMessageIdFromRealtimeRecord(payload);
	const deliveryStatus = getDeliveryStatusFromRealtimeRecord(payload);
	if (!conversationId || !messageId || !deliveryStatus) {
		return conversations as Conversation[];
	}

	const baseMessage = getRealtimeStatusMessage(
		conversations,
		conversationId,
		messageId,
	);
	if (!baseMessage) {
		return conversations as Conversation[];
	}

	const providerMessageId = getStringField(
		payload,
		"provider_message_id",
		"providerMessageId",
	);
	const statusMessage: Message = {
		...baseMessage,
		deliveryStatus,
		...(providerMessageId ? { providerMessageId } : {}),
	};

	return applyRealtimeMessageToConversations({
		conversations,
		message: statusMessage,
		conversationId,
		selectedConversationId,
	});
};

export const applyRealtimeMessageToConversations = ({
	conversations,
	message,
	conversationId,
	selectedConversationId,
	clearUnreadForOutbound = false,
}: {
	readonly conversations: readonly Conversation[];
	readonly message: Message;
	readonly conversationId: string;
	readonly selectedConversationId: string | null;
	readonly clearUnreadForOutbound?: boolean;
}): Conversation[] => {
	let changed = false;
	const next = conversations.map((conversation) => {
		if (conversation.id !== conversationId) return conversation;

		const exists = conversation.messages.some(
			(existing) => existing.id === message.id,
		);
		const messages = exists
			? conversation.messages.map((existing) =>
					existing.id === message.id ? { ...existing, ...message } : existing,
				)
			: mergeMessagesPreservingLocal(conversation.messages, [message]);
		// v0.18.205: under the inbox_sort_at order a message never re-sorts a
		// row here: inboxSortAt only changes through conversation rows from the
		// server (the trigger keeps it). lastMessageAt still advances: it is the
		// display time. A campaign send does not clear unread either.
		const keepsUnread =
			conversation.inboxSortAt !== undefined && isCampaignSendMessage(message);
		const unreadCount =
			message.direction === "inbound" &&
			conversation.id !== selectedConversationId
				? conversation.unreadCount + (exists ? 0 : 1)
				: message.direction === "outbound" &&
						clearUnreadForOutbound &&
						!keepsUnread
					? 0
					: conversation.unreadCount;
		const messageTimestamp = toTimestamp(message.createdAt);
		const currentLastSeenAt = conversation.contact.lastSeenAt;
		const nextContact =
			message.direction === "inbound" &&
			messageTimestamp > toTimestamp(currentLastSeenAt)
				? { ...conversation.contact, lastSeenAt: message.createdAt }
				: conversation.contact;
		const candidate: Conversation = {
			...conversation,
			contact: nextContact,
			lastMessageAt:
				messageTimestamp > toTimestamp(conversation.lastMessageAt)
					? message.createdAt
					: conversation.lastMessageAt,
			unreadCount,
			messages,
		};
		if (!conversationRowFieldsEqual(conversation, candidate)) {
			changed = true;
			return candidate;
		}
		return conversation;
	});
	return changed
		? [...next].sort(
				(a, b) => toTimestamp(b.lastMessageAt) - toTimestamp(a.lastMessageAt),
			)
		: (conversations as Conversation[]);
};

export const notifyForInboundMessageRecord = async ({
	record,
	localConversations,
	operatorId,
	fetcher = fetch,
	onInboundMessage,
	onConversationFetched,
}: {
	record: Record<string, unknown>;
	localConversations: readonly Conversation[];
	operatorId: string | null | undefined;
	fetcher?: InboxConversationFetch;
	onInboundMessage: InboundNotificationHandler;
	onConversationFetched?: (conversation: Conversation) => void;
}): Promise<MsnPopupNotification | null> => {
	const conversationId = getConversationIdFromMessageRecord(record);
	if (!conversationId) return null;

	const localConversation = localConversations.find(
		(conversation) => conversation.id === conversationId,
	);
	if (
		localConversation &&
		canNotifyOperatorForConversation(localConversation, operatorId)
	) {
		const notification = buildNotificationFromMessageRecord(
			record,
			localConversation,
		);
		onInboundMessage(conversationId, notification);
		return notification;
	}

	try {
		const params = new URLSearchParams({ ids: conversationId });
		const response = await fetcher(
			`/api/inbox/conversations?${params.toString()}`,
			{ cache: "no-store" },
		);
		if (!response.ok) {
			return null;
		}

		const payload = (await response.json()) as {
			conversations?: Conversation[];
		};
		const fetchedConversation = payload.conversations?.find(
			(conversation) => conversation.id === conversationId,
		);
		if (!fetchedConversation) {
			return null;
		}
		onConversationFetched?.(fetchedConversation);

		if (!canNotifyOperatorForConversation(fetchedConversation, operatorId)) {
			return null;
		}

		const notification = buildNotificationFromMessageRecord(
			record,
			fetchedConversation,
		);
		onInboundMessage(conversationId, notification);
		return notification;
	} catch {
		return null;
	}
};
