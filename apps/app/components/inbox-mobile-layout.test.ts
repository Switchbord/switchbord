import type { Conversation } from "@repo/domain";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import {
	InboxMobileLayout,
	resolveMobileConversationRowVisualState,
} from "./inbox-mobile-layout";

const mobileConversation: Conversation = {
	id: "conversation-1",
	channel: { id: "channel-1", provider: "meta_whatsapp_cloud" },
	contact: {
		id: "contact-1",
		externalReferenceId: "external-1",
		name: "Ada Traveller",
		phoneNumber: "+155****4567",
		locale: "en_US",
		subscriberStatus: "subscribed",
		totalOrders: 0,
		lifetimeValue: 0,
		notes: [],
		tags: [],
	},
	subject: "Summer trip",
	assignmentStatus: "unassigned",
	status: "open",
	queue: "General",
	unreadCount: 0,
	lastMessageAt: "2026-07-07T10:00:00Z",
	serviceWindowClosesAt: "2026-07-08T10:00:00Z",
	serviceWindowState: "open",
	tags: [],
	notes: [],
	quickActions: [],
	messages: [
		{
			id: "message-1",
			direction: "inbound" as const,
			deliveryStatus: "delivered" as const,
			authorLabel: "Customer",
			body: "Hello",
			createdAt: "2026-07-07T10:00:00Z",
		},
	],
};

const baseConversation = {
	gbAgentDraft: null,
	unreadCount: 1,
	messages: [
		{
			id: "inbound-1",
			direction: "inbound" as const,
			deliveryStatus: "delivered" as const,
			authorLabel: "Customer",
			body: "Siamo in 4",
			createdAt: "2026-07-05T08:05:00Z",
		},
	],
};

describe("resolveMobileConversationRowVisualState", () => {
	it("renders successful GB-Agent auto-sends as green hachure and effective-read", () => {
		const state = resolveMobileConversationRowVisualState({
			...baseConversation,
			messages: [
				...baseConversation.messages,
				{
					id: "outbound-ai-1",
					direction: "outbound" as const,
					deliveryStatus: "sent" as const,
					authorLabel: "GB Agent",
					body: "Perfetto, ecco la proposta aggiornata.",
					createdAt: "2026-07-05T08:06:00Z",
				},
			],
		});

		expect(state).toEqual({
			effectiveHasUnread: false,
			hachureTone: "green",
		});
	});

	it("keeps normal operator outbounds with unread history in unread styling", () => {
		const state = resolveMobileConversationRowVisualState({
			...baseConversation,
			messages: [
				...baseConversation.messages,
				{
					id: "outbound-human-1",
					direction: "outbound" as const,
					deliveryStatus: "sent" as const,
					authorLabel: "Operator",
					body: "Rispondo io.",
					createdAt: "2026-07-05T08:06:00Z",
				},
			],
		});

		expect(state).toEqual({
			effectiveHasUnread: true,
			hachureTone: null,
		});
	});

	it("maps mobile generating, human-review, and hard-fail states to hachure tones", () => {
		expect(
			resolveMobileConversationRowVisualState(baseConversation, {
				status: "streaming",
				phase: "thinking",
				handoffReason: null,
			}).hachureTone,
		).toBe("violet");
		expect(
			resolveMobileConversationRowVisualState({
				...baseConversation,
				gbAgentDraft: {
					id: "draft-1",
					status: "human_review" as const,
					proposedAt: "2026-07-05T08:06:00Z",
				},
			}).hachureTone,
		).toBe("amber");
		expect(
			resolveMobileConversationRowVisualState(baseConversation, {
				status: "error",
				phase: "failed",
				handoffReason: null,
			}).hachureTone,
		).toBe("red");
	});

	// ── Soft-end (PR B): a no_reply run is quiet, never amber ─────────────────

	it("keeps a no_reply run tone-free on mobile rows", () => {
		expect(
			resolveMobileConversationRowVisualState(baseConversation, {
				status: "final",
				phase: "no_reply",
				handoffReason: null,
				terminalDisposition: "no_reply",
			}).hachureTone,
		).toBeNull();
		// Even with a stale handoffReason from an earlier leg (the pre-PR-B
		// coercion), a soft ending must not paint the "needs human" amber tone.
		expect(
			resolveMobileConversationRowVisualState(baseConversation, {
				status: "final",
				phase: "no_reply",
				handoffReason: "no_reply",
				terminalDisposition: "no_reply",
			}).hachureTone,
		).toBeNull();
	});

	it("still shows amber for a genuine human_review run on mobile rows", () => {
		expect(
			resolveMobileConversationRowVisualState(baseConversation, {
				status: "final",
				phase: "failed",
				handoffReason: "needs_human",
				terminalDisposition: "human_review",
			}).hachureTone,
		).toBe("amber");
	});
});

describe("InboxMobileLayout contact detail hydration", () => {
	afterEach(() => cleanup());

	it("requests selected detail hydration when the mobile Info pane opens", () => {
		const hydrate = vi.fn();
		const layout = createElement(InboxMobileLayout, {
			conversations: [mobileConversation],
			templates: [],
			onHydrateConversationDetail: hydrate,
		});
		render(
			createElement(NextIntlClientProvider, {
				locale: "en",
				messages,
				children: layout,
			} as {
				locale: string;
				messages: typeof messages;
				children: ReactNode;
			}),
		);

		fireEvent.click(screen.getAllByText("Ada Traveller")[0]);
		fireEvent.click(screen.getByLabelText("View contact info"));

		expect(hydrate).toHaveBeenCalledWith("conversation-1");
	});
});
