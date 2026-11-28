import type { Conversation, Message } from "@repo/domain";
import { describe, expect, it } from "vitest";
import { sortConversationsByInboxPriority } from "./inbox/conversation-actions-menu";
import { applyBroadRefreshKeepingNewerRows } from "./inbox/inbox-refresh-sync";
import {
	applyBroadRefreshPreservation,
	applyRealtimeMessageToConversations,
	buildMessageFromRealtimeRecord,
	deriveConversationCursorFrontier,
	mergeConversations,
	withLocalInboxActivity,
} from "./inbox-workspace-helpers";

// v0.18.205: inbox ordering by the server's inboxSortAt
// (INBOX_SORT_KEY=inbox_sort_at), which campaign sends never advance.
// Synthetic ids and contacts only.

const minutesAgo = (minutes: number) =>
	new Date(Date.now() - minutes * 60 * 1000).toISOString();

const inbound = (id: string, createdAt: string): Message => ({
	id,
	direction: "inbound",
	deliveryStatus: "delivered",
	authorLabel: "Customer",
	body: `Inbound ${id}`,
	createdAt,
});

const operatorReply = (id: string, createdAt: string): Message => ({
	id,
	direction: "outbound",
	deliveryStatus: "sent",
	sendMode: "freeform",
	authorLabel: "Operator One",
	body: `Reply ${id}`,
	createdAt,
	meta: { clientMessageId: `client-${id}` },
});

const campaignSend = (id: string, createdAt: string): Message => ({
	id,
	direction: "outbound",
	deliveryStatus: "accepted",
	sendMode: "template",
	authorLabel: "Campaign",
	body: "Synthetic campaign body",
	createdAt,
	meta: { clientMessageId: `campaign-recipient:recipient-${id}` },
});

const makeConversation = (
	overrides: Partial<Conversation> & {
		id: string;
		lastMessageAt: string;
		messages: readonly Message[];
	},
): Conversation => {
	const { id, lastMessageAt, ...rest } = overrides;
	return {
		id,
		channel: { id: "channel-1", provider: "meta_whatsapp_cloud" },
		contact: {
			id: `contact-${id}`,
			externalReferenceId: `external-${id}`,
			name: `Contact ${id}`,
			phoneNumber: "+155****0000",
			locale: "en_US",
			subscriberStatus: "subscribed",
			totalOrders: 0,
			lifetimeValue: 0,
			notes: [],
			tags: [],
		},
		subject: "",
		assignmentStatus: "unassigned",
		status: "open",
		queue: "general",
		unreadCount: 0,
		lastMessageAt,
		serviceWindowClosesAt: "2026-11-21T00:00:00.000Z",
		serviceWindowState: "open",
		tags: [],
		notes: [],
		quickActions: [],
		...rest,
	};
};

const ids = (conversations: readonly { id: string }[]) =>
	conversations.map((conversation) => conversation.id);

describe("sidebar order with inboxSortAt", () => {
	it("keeps an existing conversation in place when a campaign send lands, though lastMessageAt and the preview changed", () => {
		const sentAt = minutesAgo(1);
		const sorted = sortConversationsByInboxPriority([
			// Reached by the campaign: the old worker advanced lastMessageAt to
			// the send; the sort key still says 3 hours ago.
			makeConversation({
				id: "reached",
				lastMessageAt: sentAt,
				inboxSortAt: minutesAgo(180),
				messages: [campaignSend("m-campaign", sentAt)],
			}),
			makeConversation({
				id: "real-2h",
				lastMessageAt: minutesAgo(120),
				inboxSortAt: minutesAgo(120),
				messages: [inbound("m-real", minutesAgo(120))],
			}),
			makeConversation({
				id: "real-4h",
				lastMessageAt: minutesAgo(240),
				inboxSortAt: minutesAgo(240),
				messages: [inbound("m-older", minutesAgo(240))],
			}),
		]);
		expect(ids(sorted)).toEqual(["real-2h", "reached", "real-4h"]);
	});

	it("lists conversations without inbox activity last, as read, ordered by lastMessageAt", () => {
		const sorted = sortConversationsByInboxPriority([
			makeConversation({
				id: "campaign-new-1",
				lastMessageAt: minutesAgo(1),
				inboxSortAt: null,
				messages: [campaignSend("m-1", minutesAgo(1))],
			}),
			makeConversation({
				id: "real-outbound-3h",
				lastMessageAt: minutesAgo(180),
				inboxSortAt: minutesAgo(180),
				messages: [operatorReply("m-reply", minutesAgo(180))],
			}),
			makeConversation({
				id: "campaign-new-2",
				lastMessageAt: minutesAgo(2),
				inboxSortAt: null,
				messages: [campaignSend("m-2", minutesAgo(2))],
			}),
		]);
		expect(ids(sorted)).toEqual([
			"real-outbound-3h",
			"campaign-new-1",
			"campaign-new-2",
		]);
	});

	it("still ranks an unread customer message first", () => {
		const sorted = sortConversationsByInboxPriority([
			makeConversation({
				id: "recent-read",
				lastMessageAt: minutesAgo(1),
				inboxSortAt: minutesAgo(1),
				messages: [inbound("m-1", minutesAgo(1))],
			}),
			makeConversation({
				id: "unread-older",
				lastMessageAt: minutesAgo(90),
				inboxSortAt: minutesAgo(90),
				unreadCount: 1,
				messages: [inbound("m-2", minutesAgo(90))],
			}),
		]);
		expect(ids(sorted)[0]).toBe("unread-older");
	});

	it("without inboxSortAt (flag off) orders exactly by lastMessageAt as before", () => {
		const sentAt = minutesAgo(1);
		const sorted = sortConversationsByInboxPriority([
			makeConversation({
				id: "real-2h",
				lastMessageAt: minutesAgo(120),
				messages: [inbound("m-real", minutesAgo(120))],
			}),
			makeConversation({
				id: "reached",
				lastMessageAt: sentAt,
				messages: [campaignSend("m-campaign", sentAt)],
			}),
		]);
		expect(ids(sorted)).toEqual(["reached", "real-2h"]);
	});
});

describe("realtime: a message never re-sorts; the conversation row does", () => {
	const initial = () => [
		makeConversation({
			id: "real",
			lastMessageAt: minutesAgo(30),
			inboxSortAt: minutesAgo(30),
			messages: [inbound("m-real", minutesAgo(30))],
		}),
		makeConversation({
			id: "recipient",
			lastMessageAt: minutesAgo(120),
			inboxSortAt: minutesAgo(120),
			messages: [inbound("m-earlier", minutesAgo(120))],
		}),
	];

	it("keeps the row in place when a campaign send lands over realtime (only lastMessageAt, the display time, moves)", () => {
		const current = initial();
		const sentAt = minutesAgo(1);
		const message = buildMessageFromRealtimeRecord(
			{
				id: "m-campaign",
				conversation_id: "recipient",
				direction: "outbound",
				status: "accepted",
				send_mode: "template",
				author_label: "Campaign",
				client_message_id: "campaign-recipient:recipient-synthetic",
				body: "Synthetic campaign body",
				created_at: sentAt,
			},
			current[1],
		) as Message;
		const next = applyRealtimeMessageToConversations({
			conversations: current,
			message,
			conversationId: "recipient",
			selectedConversationId: null,
			clearUnreadForOutbound: true,
		});
		const recipient = next.find((row) => row.id === "recipient");
		expect(recipient?.inboxSortAt).toBe(current[1]?.inboxSortAt);
		expect(recipient?.lastMessageAt).toBe(sentAt);
		expect(ids(sortConversationsByInboxPriority(next))).toEqual([
			"real",
			"recipient",
		]);
	});

	it("does not re-sort on a raw message even when the payload lacks campaign fields (realtime v2 shape)", () => {
		const current = initial();
		const sentAt = minutesAgo(1);
		const next = applyRealtimeMessageToConversations({
			conversations: current,
			// No author_label / client_message_id / send_mode.
			message: {
				id: "m-bare",
				direction: "outbound",
				deliveryStatus: "sent",
				authorLabel: "Operator",
				body: "",
				createdAt: sentAt,
			},
			conversationId: "recipient",
			selectedConversationId: null,
		});
		expect(next.find((row) => row.id === "recipient")?.inboxSortAt).toBe(
			current[1]?.inboxSortAt,
		);
		expect(ids(sortConversationsByInboxPriority(next))).toEqual([
			"real",
			"recipient",
		]);
	});

	it("moves the row to the top for an inbound reply, and keeps it there once the refreshed row carries the trigger's sort key", () => {
		const replyAt = minutesAgo(0);
		const afterReply = applyRealtimeMessageToConversations({
			conversations: initial(),
			message: inbound("m-reply", replyAt),
			conversationId: "recipient",
			selectedConversationId: null,
		});
		expect(ids(sortConversationsByInboxPriority(afterReply))[0]).toBe(
			"recipient",
		);

		// Targeted refresh: the server row now has inbox_sort_at = reply time.
		const refreshed = mergeConversations(afterReply, [
			makeConversation({
				id: "recipient",
				lastMessageAt: replyAt,
				inboxSortAt: replyAt,
				unreadCount: 0,
				messages: [inbound("m-reply", replyAt)],
			}),
		]);
		expect(refreshed.find((row) => row.id === "recipient")?.inboxSortAt).toBe(
			replyAt,
		);
		expect(ids(sortConversationsByInboxPriority(refreshed))[0]).toBe(
			"recipient",
		);
	});

	it("does not let a campaign send clear an unread customer message", () => {
		const current = [
			makeConversation({
				id: "unread",
				lastMessageAt: minutesAgo(20),
				inboxSortAt: minutesAgo(20),
				unreadCount: 1,
				messages: [inbound("m-unread", minutesAgo(20))],
			}),
		];
		const next = applyRealtimeMessageToConversations({
			conversations: current,
			message: campaignSend("m-campaign", minutesAgo(1)),
			conversationId: "unread",
			selectedConversationId: null,
			clearUnreadForOutbound: true,
		});
		expect(next[0]?.unreadCount).toBe(1);
	});
});

describe("merge, frontier and broad refresh with inboxSortAt", () => {
	it("applies a changed sort key from a refresh, and drops a stale one when the server stops sending it (fallback or rollback)", () => {
		const advancedAt = minutesAgo(5);
		const loaded = [
			makeConversation({
				id: "a",
				lastMessageAt: minutesAgo(10),
				inboxSortAt: minutesAgo(60),
				messages: [inbound("m-1", minutesAgo(60))],
			}),
		];
		const advanced = mergeConversations(loaded, [
			{ ...loaded[0], inboxSortAt: advancedAt } as Conversation,
		]);
		expect(advanced[0]?.inboxSortAt).toBe(advancedAt);
		const withoutField = { ...loaded[0] } as Conversation & {
			inboxSortAt?: string | null;
		};
		delete withoutField.inboxSortAt;
		const recency = mergeConversations(advanced, [withoutField]);
		expect(recency[0]?.inboxSortAt).toBeUndefined();
		expect("inboxSortAt" in (recency[0] ?? {})).toBe(false);
	});

	it("derives the keyset frontier from inboxSortAt and skips conversations without inbox activity", () => {
		const frontier = deriveConversationCursorFrontier([
			{
				id: "a",
				lastMessageAt: "2026-11-20T12:00:00.000Z",
				inboxSortAt: "2026-11-01T08:00:00.000Z",
			},
			{
				id: "b",
				lastMessageAt: "2026-11-20T09:00:00.000Z",
				inboxSortAt: "2026-11-20T09:00:00.000Z",
			},
			{
				id: "c",
				lastMessageAt: "2026-10-01T00:00:00.000Z",
				inboxSortAt: null,
			},
		]);
		// Tagged with its order, so the server never reads it as a recency cursor.
		expect(frontier).toEqual({
			lastMessageAt: "2026-11-01T08:00:00.000Z",
			id: "a",
			tier: "main",
		});
		// Without inboxSortAt (flag off) the frontier keeps the old, untagged shape.
		expect(
			deriveConversationCursorFrontier([
				{ id: "b", lastMessageAt: "2026-11-20T09:00:00.000Z" },
			]),
		).toEqual({ lastMessageAt: "2026-11-20T09:00:00.000Z", id: "b" });
	});

	it("keeps loaded conversations without inbox activity that a first-page refresh does not list", () => {
		const real = makeConversation({
			id: "real",
			lastMessageAt: minutesAgo(10),
			inboxSortAt: minutesAgo(10),
			messages: [inbound("m-1", minutesAgo(10))],
		});
		const unsorted = makeConversation({
			id: "campaign-only",
			lastMessageAt: minutesAgo(1),
			inboxSortAt: null,
			messages: [campaignSend("m-2", minutesAgo(1))],
		});
		const merged = applyBroadRefreshPreservation([real, unsorted], [real]);
		expect(ids(merged).sort()).toEqual(["campaign-only", "real"]);
	});

	it("keeps a row whose local activity is newer than the broad request (debounced refresh race)", () => {
		const requestStartedAt = Date.now() - 2_000;
		const stale = makeConversation({
			id: "recipient",
			lastMessageAt: minutesAgo(120),
			inboxSortAt: minutesAgo(120),
			unreadCount: 0,
			messages: [inbound("m-earlier", minutesAgo(120))],
		});
		// The inbound arrived over realtime after the broad request started;
		// its targeted refresh has not started yet.
		const local = applyRealtimeMessageToConversations({
			conversations: [stale],
			message: inbound("m-reply", new Date().toISOString()),
			conversationId: "recipient",
			selectedConversationId: null,
		});
		const merged = applyBroadRefreshKeepingNewerRows(
			local,
			[stale],
			() => false,
			requestStartedAt,
		);
		expect(merged[0]?.unreadCount).toBe(1);
		expect(merged[0]?.messages.map((message) => message.id)).toContain(
			"m-reply",
		);
	});
});

describe("withLocalInboxActivity", () => {
	it("advances the sort key with a 1:1 send when the server orders by it", () => {
		expect(
			withLocalInboxActivity(
				{ inboxSortAt: "2026-11-20T09:00:00.000Z" },
				"2026-11-20T10:00:00.000Z",
			),
		).toEqual({
			lastMessageAt: "2026-11-20T10:00:00.000Z",
			inboxSortAt: "2026-11-20T10:00:00.000Z",
		});
		expect(
			withLocalInboxActivity({ inboxSortAt: null }, "2026-11-20T10:00:00.000Z"),
		).toEqual({
			lastMessageAt: "2026-11-20T10:00:00.000Z",
			inboxSortAt: "2026-11-20T10:00:00.000Z",
		});
	});

	it("only moves lastMessageAt when the server does not send the sort key", () => {
		expect(withLocalInboxActivity({}, "2026-11-20T10:00:00.000Z")).toEqual({
			lastMessageAt: "2026-11-20T10:00:00.000Z",
		});
	});
});
