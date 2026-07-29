import type { Conversation, Message } from "@repo/domain";
import { describe, expect, it } from "vitest";
import { buildInboxChatClipboardJson } from "./inbox-copy-chat-export";

const baseMessage = (overrides: Partial<Message> = {}): Message => ({
	id: "msg-1",
	direction: "inbound",
	deliveryStatus: "delivered",
	authorLabel: "Ari Rossi",
	body: "Vorrei un preventivo per agosto",
	createdAt: "2026-06-12T10:00:00.000Z",
	...overrides,
});

const baseConversation = (
	overrides: Partial<Conversation> = {},
): Conversation => ({
	id: "conv-1",
	contact: {
		id: "contact-1",
		externalReferenceId: "wa-390000000000",
		name: "Ari Rossi",
		phoneNumber: "+390000000000",
		email: "ari@example.com",
		locale: "it",
		subscriberStatus: "subscribed",
		totalOrders: 2,
		lifetimeValue: 1250,
		notes: [],
		tags: [{ id: "vip", label: "VIP", tone: "neutral" }],
	},
	channel: {
		id: "channel-1",
		provider: "meta_whatsapp_cloud",
		displayName: "GB WhatsApp",
	},
	subject: "WhatsApp +390000000000",
	assignmentStatus: "assigned",
	status: "open",
	assignee: {
		id: "operator-1",
		name: "Max",
		email: "max@example.com",
		role: "admin",
	},
	assignees: [
		{
			id: "operator-1",
			name: "Max",
			email: "max@example.com",
			role: "admin",
		},
	],
	queue: "sales",
	unreadCount: 0,
	lastMessageAt: "2026-06-12T10:02:00.000Z",
	campaign: { id: "campaign-1", name: "Estate 2026" },
	attribution: {
		provider: "meta_whatsapp_cloud",
		sourceType: "ad",
		sourceId: "ad-1",
		headline: "Vacanze agosto",
		adBodyPreview: "Prenota la tua vacanza",
		ctwaClid: "ctwa-1",
		metaAdId: "meta-ad-1",
		metaAdName: "Ferragosto creative",
	},
	review: null,
	clientContext: {
		provider: "travio",
		contactId: "contact-1",
		practices: [
			{ travioPraticaId: "P-1", travioUrl: "https://travio.test/P-1" },
		],
		source: "udb_travel_context",
		snapshotAt: "2026-06-12T09:59:00.000Z",
		travel: {
			version: "gb_travel_context_v1",
			preferences: { flowDestinations: ["Sardegna"] },
			operatorHighlights: ["Viaggia con due bambini"],
		},
	},
	isGroup: true,
	group: {
		id: "group-1",
		name: "Famiglia Rossi",
		participantCount: 4,
		inviteLink: "https://chat.whatsapp.com/secret-invite",
	},
	serviceWindowClosesAt: "2026-06-13T10:00:00.000Z",
	serviceWindowState: "open",
	tags: [{ id: "flow", label: "flow:quote", tone: "neutral" }],
	notes: [],
	quickActions: [],
	messages: [],
	...overrides,
});

describe("buildInboxChatClipboardJson", () => {
	it("copies a JSON chat export with link, client, ad context, messages, form fill, and composer draft", () => {
		const messages = [
			baseMessage({
				id: "msg-flow",
				body: "Sent",
				meta: {
					replyKind: "interactive_flow",
					flowResponseRedacted: {
						destination: "Sardegna",
						children_ages: [4, 7],
						flow_token: "secret-token",
					},
				},
			}),
			baseMessage({
				id: "msg-ad",
				body: "Ciao, arrivo dall'annuncio",
				meta: {
					ctwaReferral: {
						sourceType: "ad",
						sourceId: "ad-2",
						headline: "Rientro da ad",
					},
				},
			}),
			baseMessage({
				id: "msg-unsupported",
				body: "[unsupported] Message type is currently not supported.",
				meta: {
					mediaType: "unsupported",
					unsupported: {
						type: "video_note",
						code: 131051,
						details: "Message type is currently not supported.",
					},
				},
			}),
		];

		const json = buildInboxChatClipboardJson({
			conversation: baseConversation(),
			messages,
			origin: "https://app.switchbord.ai",
			workspaceId: "workspace-1",
			generatedAt: "2026-06-12T10:05:00.000Z",
			pendingDrafts: [
				{
					id: "draft-1",
					source: "ai_agent",
					agent_id: "agent-secret-ish",
					content: "Pending draft visible to the operator",
					proposed_at: "2026-06-12T10:03:00.000Z",
					status: "pending",
					route: "human_review",
					intent: "quote",
					confidence: 0.92,
					handoff_reason: "handoff internals",
				},
			],
			composer: {
				text: "Bozza corrente nel composer",
				sendMode: "enter",
				attachedFile: {
					name: "quote.pdf",
					type: "application/pdf",
					size: 42_000,
					lastModified: 1_780_000_000,
				},
				stagedReply: messages[0],
			},
		});

		const parsed = JSON.parse(json);
		expect(parsed.schema).toBe("switchbord.inbox.chat_export.v1");
		expect(parsed.generatedAt).toBe("2026-06-12T10:05:00.000Z");
		expect(parsed.workspaceId).toBe("workspace-1");
		expect(parsed.conversation.id).toBe("conv-1");
		expect(parsed.conversation.uuid).toBe("conv-1");
		expect(parsed.conversation.link).toBe(
			"https://app.switchbord.ai/inbox?conversation=conv-1",
		);
		expect(parsed.client.name).toBe("Ari Rossi");
		expect(parsed.client.phoneNumber).toBe("+390000000000");
		expect(parsed.adContext.conversation.headline).toBe("Vacanze agosto");
		expect(parsed.messages).toHaveLength(3);
		expect(parsed.messages[0].flowResponse.entries).toEqual([
			{
				key: "destination",
				label: "Dove vorrebbe andare?",
				value: "Sardegna",
			},
			{
				key: "children_ages",
				label: "Età dei bambini",
				value: "4, 7",
			},
		]);
		expect(parsed.messages[1].adContext.headline).toBe("Rientro da ad");
		expect(parsed.messages[2].error.unsupported).toEqual({
			type: "video_note",
			code: 131051,
			details: "Message type is currently not supported.",
		});
		expect(parsed.composer.text).toBe("Bozza corrente nel composer");
		expect(parsed.composer.attachedFile.name).toBe("quote.pdf");
		expect(parsed.composer.stagedReply.messageId).toBe("msg-flow");
		expect(parsed.pendingDrafts).toEqual([
			{
				id: "draft-1",
				content: "Pending draft visible to the operator",
				proposedAt: "2026-06-12T10:03:00.000Z",
				status: "pending",
			},
		]);
		expect(json).not.toContain("secret-token");
		expect(json).not.toContain("secret-invite");
		expect(json).not.toContain("agent-secret-ish");
		expect(json).not.toContain("handoff internals");
	});

	it("keeps required empty-array containers when no messages or ads are loaded", () => {
		const json = buildInboxChatClipboardJson({
			conversation: baseConversation({ attribution: null }),
			messages: [],
			origin: "https://app.switchbord.ai",
			composer: { text: "", sendMode: "ctrl-enter" },
			generatedAt: "2026-06-12T10:05:00.000Z",
		});

		const parsed = JSON.parse(json);
		expect(parsed.messages).toEqual([]);
		expect(parsed.adContext).toEqual({ conversation: null, messages: [] });
		expect(parsed.pendingDrafts).toEqual([]);
	});

	it("includes the Draft-with-me run with its trace and error debug info", () => {
		const json = buildInboxChatClipboardJson({
			conversation: baseConversation(),
			messages: [],
			origin: "https://app.switchbord.ai",
			composer: { text: "", sendMode: "enter" },
			generatedAt: "2026-06-12T10:05:00.000Z",
			draftWithMe: {
				status: "error",
				phase: "failed",
				usedFallback: true,
				finalDraftText: "",
				handoffReason: "needs_pricing_confirmation",
				inboundMessageId: "msg-1",
				sessionId: "dwm-abc123",
				traceEvents: [
					{ label: "Reading conversation", detailType: "event" },
					{ label: "Pricing lookup", detailType: "decision", status: "warn" },
				],
				lastError: {
					message: "draft-stream upstream 502",
					recoverable: false,
					detail: "AI_APICallError status=429 cause=RateLimitError",
					at: "2026-06-12T10:04:30.000Z",
				},
			},
		});

		const parsed = JSON.parse(json);
		expect(parsed.draftWithMe.status).toBe("error");
		expect(parsed.draftWithMe.phase).toBe("failed");
		expect(parsed.draftWithMe.usedFallback).toBe(true);
		expect(parsed.draftWithMe.handoffReason).toBe("needs_pricing_confirmation");
		expect(parsed.draftWithMe.sessionId).toBe("dwm-abc123");
		expect(parsed.draftWithMe.inboundMessageId).toBe("msg-1");
		expect(parsed.draftWithMe.traceEvents).toEqual([
			{ label: "Reading conversation", detailType: "event" },
			{ label: "Pricing lookup", detailType: "decision", status: "warn" },
		]);
		// The captured error code/message is right there for on-the-fly review,
		// including the content-free upstream failure class.
		expect(parsed.draftWithMe.lastError).toEqual({
			message: "draft-stream upstream 502",
			recoverable: false,
			detail: "AI_APICallError status=429 cause=RateLimitError",
			at: "2026-06-12T10:04:30.000Z",
		});
	});

	it("carries the generated draft text when a run produced one", () => {
		const json = buildInboxChatClipboardJson({
			conversation: baseConversation(),
			messages: [],
			origin: "https://app.switchbord.ai",
			composer: { text: "", sendMode: "enter" },
			generatedAt: "2026-06-12T10:05:00.000Z",
			draftWithMe: {
				status: "final",
				phase: "ready",
				usedFallback: false,
				finalDraftText: "Ciao Ari, ecco il preventivo per agosto…",
				handoffReason: null,
				inboundMessageId: "msg-1",
				sessionId: "dwm-xyz",
			},
		});

		const parsed = JSON.parse(json);
		expect(parsed.draftWithMe.status).toBe("final");
		expect(parsed.draftWithMe.finalDraftText).toBe(
			"Ciao Ari, ecco il preventivo per agosto…",
		);
		// No error and no trace → those keys are omitted (compact).
		expect(parsed.draftWithMe.lastError).toBeUndefined();
		expect(parsed.draftWithMe.traceEvents).toBeUndefined();
	});

	it("omits draftWithMe when there is no run or the run is idle", () => {
		const idle = JSON.parse(
			buildInboxChatClipboardJson({
				conversation: baseConversation(),
				messages: [],
				origin: "https://app.switchbord.ai",
				composer: { text: "", sendMode: "enter" },
				draftWithMe: {
					status: "idle",
					phase: "idle",
					usedFallback: false,
					finalDraftText: "",
					handoffReason: null,
					inboundMessageId: null,
					sessionId: null,
				},
			}),
		);
		expect(idle.draftWithMe).toBeUndefined();

		const none = JSON.parse(
			buildInboxChatClipboardJson({
				conversation: baseConversation(),
				messages: [],
				origin: "https://app.switchbord.ai",
				composer: { text: "", sendMode: "enter" },
			}),
		);
		expect(none.draftWithMe).toBeUndefined();
	});
});
