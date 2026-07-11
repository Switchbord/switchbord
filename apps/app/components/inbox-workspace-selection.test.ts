import type { Conversation } from "@repo/domain";
import { describe, expect, it, vi } from "vitest";

import {
	buildInboxConversationTab,
	getInboxVisibleConversations,
	getSelectedPendingDrafts,
	hasDuplicateOutboundMessageBody,
	normalizeDuplicateMessageBody,
	notifyForInboundMessageRecord,
	resolveInboxSelectedConversation,
	resolveSelectedConversationAfterFilterChange,
	shouldClearDisappearedSeededDraft,
	shouldClearStaleComposerSeed,
} from "./inbox-workspace";

const buildConversation = (
	overrides: Partial<Conversation> = {},
): Conversation => ({
	id: "conversation-1",
	channel: { id: "channel-1", provider: "meta_whatsapp_cloud" },
	contact: {
		id: "contact-1",
		externalReferenceId: "wa-contact-1",
		name: "Ada Lovelace",
		phoneNumber: "+15550100",
		locale: "en",
		subscriberStatus: "subscribed",
		totalOrders: 0,
		lifetimeValue: 0,
		notes: [],
		tags: [],
	},
	subject: "Ada Lovelace",
	assignmentStatus: "unassigned",
	status: "open",
	queue: "support",
	unreadCount: 1,
	lastMessageAt: "2026-04-30T12:00:00.000Z",
	serviceWindowClosesAt: "2026-05-01T12:00:00.000Z",
	serviceWindowState: "open",
	tags: [],
	notes: [],
	quickActions: [],
	messages: [],
	...overrides,
});

const inboundRecord = (
	overrides: Record<string, unknown> = {},
): Record<string, unknown> => ({
	id: "message-1",
	conversation_id: "conversation-1",
	direction: "inbound",
	body: "Hello from WhatsApp",
	created_at: "2026-04-30T12:01:00.000Z",
	...overrides,
});

describe("getSelectedPendingDrafts", () => {
	it("filters stale pending drafts from previously selected conversations", () => {
		const selected = {
			id: "draft-selected",
			conversation_id: "conversation-selected",
			source: "ai_agent",
			content: "correct draft",
			proposed_at: "2026-07-04T12:53:23.609Z",
			status: "pending" as const,
		};
		const stale = {
			...selected,
			id: "draft-stale",
			conversation_id: "conversation-stale",
			content: "stale draft from another tab",
		};

		expect(
			getSelectedPendingDrafts([stale, selected], "conversation-selected"),
		).toEqual([selected]);
		expect(getSelectedPendingDrafts([stale, selected], null)).toEqual([]);
	});
});

describe("duplicate composer send helpers", () => {
	it("normalizes whitespace and case before comparing duplicate outbound bodies", () => {
		expect(normalizeDuplicateMessageBody("  Ciao   Marco\nCome stai? ")).toBe(
			"ciao marco come stai?",
		);
	});

	it("detects only outbound duplicate bodies in the loaded thread", () => {
		const outbound = {
			id: "outbound-1",
			direction: "outbound" as const,
			deliveryStatus: "sent" as const,
			authorLabel: "GB Agent",
			body: "Ciao Marco, ecco il preventivo aggiornato.",
			createdAt: "2026-07-04T12:53:23.609Z",
		};
		const inboundSameText = {
			...outbound,
			id: "inbound-1",
			direction: "inbound" as const,
			authorLabel: "Customer",
		};

		expect(
			hasDuplicateOutboundMessageBody(
				[inboundSameText, outbound],
				" ciao marco,  ecco il preventivo aggiornato. ",
			),
		).toBe(true);
		expect(
			hasDuplicateOutboundMessageBody([inboundSameText], outbound.body),
		).toBe(false);
	});
});

describe("disappeared seeded draft clearing", () => {
	it("clears only untouched seeded composer content", () => {
		expect(shouldClearDisappearedSeededDraft("AI draft", "AI draft")).toBe(
			true,
		);
		expect(
			shouldClearDisappearedSeededDraft(
				"AI draft with operator edit",
				"AI draft",
			),
		).toBe(false);
		expect(shouldClearDisappearedSeededDraft("AI draft", null)).toBe(false);
	});
});

describe("stale composer seed clearing", () => {
	it("clears a responder reply that was sent, even if this browser lacks its original seed metadata", () => {
		const seed = {
			body: "GB-Agent reply",
			inboundMessageId: "inbound-at-draft-time",
		};
		const responderReply = {
			id: "agent-outbound",
			direction: "outbound" as const,
			body: seed.body,
			meta: { aiGenerated: true, sourceDraftId: "draft-1" },
		};
		expect(
			shouldClearStaleComposerSeed({
				currentDraft: seed.body,
				latestMessage: responderReply,
				messages: [responderReply],
				seed: null,
			}),
		).toBe(true);
		expect(
			shouldClearStaleComposerSeed({
				currentDraft: `${seed.body}\nHuman addition`,
				latestMessage: responderReply,
				messages: [responderReply],
				seed,
			}),
		).toBe(false);
	});

	it("clears an untouched responder seed when the customer follows up", () => {
		const seed = {
			body: "GB-Agent reply",
			inboundMessageId: "inbound-at-draft-time",
		};
		expect(
			shouldClearStaleComposerSeed({
				currentDraft: seed.body,
				latestMessage: {
					id: "new-inbound",
					direction: "inbound",
					body: "A follow-up from the customer",
				},
				seed,
			}),
		).toBe(true);
	});

	it("preserves a locally edited or still-current seed", () => {
		const seed = {
			body: "GB-Agent reply",
			inboundMessageId: "inbound-at-draft-time",
		};
		expect(
			shouldClearStaleComposerSeed({
				currentDraft: "GB-Agent reply with a human edit",
				latestMessage: {
					id: "new-inbound",
					direction: "inbound",
					body: "A follow-up from the customer",
				},
				seed,
			}),
		).toBe(false);
		expect(
			shouldClearStaleComposerSeed({
				currentDraft: seed.body,
				latestMessage: {
					id: seed.inboundMessageId,
					direction: "inbound",
					body: "The message that created the reply",
				},
				seed,
			}),
		).toBe(false);
	});
});

const tabCopy = {
	conversationFallbackName: "Conversation",
	groupFallbackName: "Group conversation",
	participantCount: (count: number) => `${count} participants`,
};

describe("buildInboxConversationTab", () => {
	it("uses the contact display name and phone number for direct conversation tabs", () => {
		expect(buildInboxConversationTab(buildConversation(), tabCopy)).toEqual({
			id: "conversation-1",
			title: "Ada Lovelace",
			subtitle: "+15550100",
		});
	});

	it("uses group display metadata for group conversation tabs", () => {
		expect(
			buildInboxConversationTab(
				buildConversation({
					id: "group-1",
					isGroup: true,
					group: {
						id: "120363-group",
						name: "Sales team",
						participantCount: 5,
					},
				}),
				tabCopy,
			),
		).toEqual({
			id: "group-1",
			title: "Sales team",
			subtitle: "5 participants",
		});
	});
});

describe("resolveInboxSelectedConversation", () => {
	it("keeps an explicitly selected search result open even when it is outside the visible filtered list", () => {
		const olderVisible = { id: "visible-thread", subject: "Visible thread" };
		const searchResultThread = {
			id: "search-result-thread",
			subject: "Matched by message search",
		};

		expect(
			resolveInboxSelectedConversation(
				[olderVisible, searchResultThread],
				[olderVisible],
				"search-result-thread",
			),
		).toBe(searchResultThread);
	});

	it("keeps an explicitly search-selected direct thread open when Groups-only is otherwise active", () => {
		const directThread = { id: "direct-thread", isGroup: false };
		const groupThread = { id: "group-thread", isGroup: true };

		expect(
			resolveInboxSelectedConversation(
				[directThread, groupThread],
				[groupThread],
				"direct-thread",
				{ requireVisible: false },
			),
		).toBe(directThread);
	});

	it("clears an explicitly selected direct thread when Groups-only hides it", () => {
		const directThread = { id: "direct-thread", isGroup: false };
		const groupThread = { id: "group-thread", isGroup: true };

		expect(
			resolveInboxSelectedConversation(
				[directThread, groupThread],
				[groupThread],
				"direct-thread",
				{ requireVisible: true },
			),
		).toBeNull();
	});

	it("does not fall back to the first visible thread for a selected id that has not loaded yet", () => {
		const visibleThread = { id: "visible-thread", subject: "Visible thread" };

		expect(
			resolveInboxSelectedConversation(
				[visibleThread],
				[visibleThread],
				"not-loaded-yet",
			),
		).toBeNull();
	});
});

describe("notifyForInboundMessageRecord", () => {
	it("fetches a missing local conversation before notifying for an unassigned inbound message", async () => {
		const fetcher = vi.fn(async (url: RequestInfo | URL) => {
			expect(url).toBe("/api/inbox/conversations?ids=conversation-1");
			return new Response(
				JSON.stringify({ conversations: [buildConversation()] }),
				{ status: 200 },
			);
		});
		const onInboundMessage = vi.fn();

		await notifyForInboundMessageRecord({
			record: inboundRecord(),
			localConversations: [],
			operatorId: "operator-1",
			fetcher,
			onInboundMessage,
		});

		expect(fetcher).toHaveBeenCalledTimes(1);
		expect(onInboundMessage).toHaveBeenCalledTimes(1);
		expect(onInboundMessage).toHaveBeenCalledWith(
			"conversation-1",
			expect.objectContaining({
				conversationId: "conversation-1",
				title: "Ada Lovelace",
				body: "Hello from WhatsApp",
			}),
		);
	});

	it("notifies when the fetched conversation is assigned to the current operator", async () => {
		const fetcher = vi.fn(
			async () =>
				new Response(
					JSON.stringify({
						conversations: [
							buildConversation({
								assignmentStatus: "assigned",
								assignee: {
									id: "operator-1",
									name: "Ada Operator",
									email: "ada@example.com",
									role: "agent",
								},
								assignees: [
									{
										id: "operator-1",
										name: "Ada Operator",
										email: "ada@example.com",
										role: "agent",
									},
								],
							}),
						],
					}),
					{ status: 200 },
				),
		);
		const onInboundMessage = vi.fn();

		await notifyForInboundMessageRecord({
			record: inboundRecord(),
			localConversations: [],
			operatorId: "operator-1",
			fetcher,
			onInboundMessage,
		});

		expect(fetcher).toHaveBeenCalledTimes(1);
		expect(onInboundMessage).toHaveBeenCalledWith(
			"conversation-1",
			expect.objectContaining({ conversationId: "conversation-1" }),
		);
	});

	it("rechecks a locally ineligible stale conversation before suppressing", async () => {
		const fetcher = vi.fn(async (url: RequestInfo | URL) => {
			expect(url).toBe("/api/inbox/conversations?ids=conversation-1");
			return new Response(
				JSON.stringify({ conversations: [buildConversation()] }),
				{ status: 200 },
			);
		});
		const onInboundMessage = vi.fn();
		const staleAssignedToOther = buildConversation({
			assignmentStatus: "assigned",
			assignee: {
				id: "operator-2",
				name: "Grace Hopper",
				email: "grace@example.com",
				role: "agent",
			},
		});

		await notifyForInboundMessageRecord({
			record: inboundRecord(),
			localConversations: [staleAssignedToOther],
			operatorId: "operator-1",
			fetcher,
			onInboundMessage,
		});

		expect(fetcher).toHaveBeenCalledTimes(1);
		expect(onInboundMessage).toHaveBeenCalledWith(
			"conversation-1",
			expect.objectContaining({ conversationId: "conversation-1" }),
		);
	});

	it("suppresses the popup when the fetched conversation is assigned to another operator", async () => {
		const fetcher = vi.fn(
			async () =>
				new Response(
					JSON.stringify({
						conversations: [
							buildConversation({
								assignmentStatus: "assigned",
								assignee: {
									id: "operator-2",
									name: "Grace Hopper",
									email: "grace@example.com",
									role: "agent",
								},
								assignees: [
									{
										id: "operator-2",
										name: "Grace Hopper",
										email: "grace@example.com",
										role: "agent",
									},
								],
							}),
						],
					}),
					{ status: 200 },
				),
		);
		const onInboundMessage = vi.fn();

		await notifyForInboundMessageRecord({
			record: inboundRecord(),
			localConversations: [],
			operatorId: "operator-1",
			fetcher,
			onInboundMessage,
		});

		expect(fetcher).toHaveBeenCalledTimes(1);
		expect(onInboundMessage).not.toHaveBeenCalled();
	});

	it("does not throw or notify when the fallback fetch fails", async () => {
		const fetcher = vi.fn(async () => new Response(null, { status: 500 }));
		const onInboundMessage = vi.fn();

		await expect(
			notifyForInboundMessageRecord({
				record: inboundRecord(),
				localConversations: [],
				operatorId: "operator-1",
				fetcher,
				onInboundMessage,
			}),
		).resolves.toBeNull();

		expect(fetcher).toHaveBeenCalledTimes(1);
		expect(onInboundMessage).not.toHaveBeenCalled();
	});

	it("uses the existing local conversation path without fetching", async () => {
		const fetcher = vi.fn();
		const onInboundMessage = vi.fn();

		await notifyForInboundMessageRecord({
			record: inboundRecord(),
			localConversations: [buildConversation()],
			operatorId: "operator-1",
			fetcher,
			onInboundMessage,
		});

		expect(fetcher).not.toHaveBeenCalled();
		expect(onInboundMessage).toHaveBeenCalledTimes(1);
	});
});

describe("getInboxVisibleConversations", () => {
	it("returns only group conversations while preserving source order", () => {
		const direct = buildConversation({ id: "direct", isGroup: false });
		const groupA = buildConversation({ id: "group-a", isGroup: true });
		const groupB = buildConversation({ id: "group-b", isGroup: true });

		expect(
			getInboxVisibleConversations([direct, groupA, groupB], {
				groupsOnly: true,
			}).map((conversation) => conversation.id),
		).toEqual(["group-a", "group-b"]);
	});
});

describe("resolveSelectedConversationAfterFilterChange", () => {
	it("reselects the first visible group when Groups-only excludes the selected direct thread", () => {
		expect(
			resolveSelectedConversationAfterFilterChange({
				selectedId: "direct",
				visibleConversations: [
					buildConversation({ id: "group", isGroup: true }),
				],
			}),
		).toBe("group");
	});

	it("clears selection when no group remains visible", () => {
		expect(
			resolveSelectedConversationAfterFilterChange({
				selectedId: "direct",
				visibleConversations: [],
			}),
		).toBe("");
	});
});
