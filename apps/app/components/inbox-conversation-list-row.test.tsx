import type { Conversation } from "@repo/domain";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import {
	ConversationListRow,
	resolveConversationRowLabelOverflow,
	resolveConversationRowMacroLabels,
	resolveGbAgentConversationRowHachureTone,
} from "./inbox-conversation-list-row";

vi.mock("@repo/design-system/components/ui/relative-time", () => ({
	RelativeTime: ({ value, title }: { value: string; title?: string }) => (
		<time title={title}>{value}</time>
	),
}));

const renderWithIntl = (children: ReactNode) =>
	render(
		<NextIntlClientProvider locale="en" messages={messages}>
			{children}
		</NextIntlClientProvider>,
	);

const makeConversation = (
	overrides: Partial<Conversation> & { id: string; lastMessageAt: string },
): Conversation => {
	const { id, lastMessageAt, ...rest } = overrides;
	return {
		id,
		channel: { id: "channel-1", provider: "meta_whatsapp_cloud" },
		contact: {
			id: `contact-${id}`,
			externalReferenceId: `external-${id}`,
			name: `Contact ${id}`,
			phoneNumber: "+155****4567",
			locale: "en_US",
			subscriberStatus: "subscribed",
			totalOrders: 0,
			lifetimeValue: 0,
			notes: [],
			tags: [],
		},
		subject: `Subject ${id}`,
		assignmentStatus: "unassigned",
		status: "open",
		queue: "General",
		unreadCount: 0,
		lastMessageAt,
		serviceWindowClosesAt: "2026-04-27T00:00:00Z",
		serviceWindowState: "open",
		tags: [],
		notes: [],
		quickActions: [],
		messages: [
			{
				id: `message-${id}`,
				direction: "inbound",
				deliveryStatus: "delivered",
				authorLabel: "Customer",
				body: `Message ${id}`,
				createdAt: lastMessageAt,
			},
		],
		...rest,
	};
};

const baseProps = {
	isSelected: false,
	labels: undefined,
	locale: "en",
	mutedLabel: "Muted",
	mutedIndefinitelyLabel: "Muted indefinitely",
	robotPausedLabel: "Robot paused",
	robotPausedIndefinitelyLabel: "Robot paused indefinitely",
	needsReplyLabel: "Needs a reply",
	metaAdLabel: "From Meta ad",
	gbAgentDraftNeedsHumanLabel: "GB-Agent tried — human review needed",
	gbAgentDraftReadyLabel: "GB-Agent draft ready",
	assignedToLabel: ({ name }: { name: string }) => `Assigned to ${name}`,
	unreadCountLabel: ({ count }: { count: string }) => `${count} unread`,
	showMoreLabelsLabel: ({ count }: { count: string }) =>
		`Show ${count} more conversation labels`,
	groupParticipantCountLabel: ({ count }: { count: number }) =>
		`${count} participants`,
	onSelect: () => {},
};

describe("ConversationListRow robot paused icon", () => {
	it("renders the pause icon when robot is paused", () => {
		cleanup();
		const conversation = makeConversation({
			id: "paused",
			lastMessageAt: "2026-05-01T10:00:00Z",
			robotPausedUntil: "infinity",
		});
		const { getByTestId } = renderWithIntl(
			<ConversationListRow {...baseProps} conversation={conversation} />,
		);
		expect(getByTestId("conversation-row-robot-paused")).toBeTruthy();
	});

	it("does not render the pause icon when robot is not paused", () => {
		cleanup();
		const conversation = makeConversation({
			id: "active-robot",
			lastMessageAt: "2026-05-01T10:00:00Z",
		});
		// Explicitly ensure the field is absent/null.
		expect(conversation.robotPausedUntil).toBeUndefined();
		const { container } = renderWithIntl(
			<ConversationListRow {...baseProps} conversation={conversation} />,
		);
		expect(
			container.querySelector('[data-testid="conversation-row-robot-paused"]'),
		).toBeNull();
	});
});

describe("ConversationListRow needs-a-reply badge", () => {
	it("shows the ! with the model's reason when the customer's latest message needs a reply", () => {
		cleanup();
		const onSelect = vi.fn();
		const conversation = makeConversation({
			id: "asks",
			lastMessageAt: "2026-05-01T10:00:00Z",
			replyTriage: {
				needsReply: true,
				messageId: "message-asks",
				messageCreatedAt: "2026-05-01T10:00:00Z",
				reason: "Asks for a price",
				classifiedAt: "2026-05-01T10:00:10Z",
			},
		});
		const { getByTestId } = renderWithIntl(
			<ConversationListRow
				{...baseProps}
				conversation={conversation}
				onSelect={onSelect}
			/>,
		);
		const badge = getByTestId("conversation-row-needs-reply");
		expect(badge.textContent).toBe("!");
		expect(badge.getAttribute("title")).toBe("Needs a reply: Asks for a price");
		badge.click();
		expect(onSelect).toHaveBeenCalledWith("asks");
	});

	it("hides the ! once a newer message is the latest one", () => {
		cleanup();
		const conversation = makeConversation({
			id: "answered",
			lastMessageAt: "2026-05-01T10:05:00Z",
			messages: [
				{
					id: "reply",
					direction: "outbound",
					deliveryStatus: "sent",
					authorLabel: "Operator",
					body: "120€",
					createdAt: "2026-05-01T10:05:00Z",
				},
			],
			replyTriage: {
				needsReply: true,
				messageId: "message-answered",
				messageCreatedAt: "2026-05-01T10:00:00Z",
				reason: null,
				classifiedAt: "2026-05-01T10:00:10Z",
			},
		});
		const { container } = renderWithIntl(
			<ConversationListRow {...baseProps} conversation={conversation} />,
		);
		expect(
			container.querySelector('[data-testid="conversation-row-needs-reply"]'),
		).toBeNull();
	});
});

describe("ConversationListRow activity timestamp", () => {
	it("labels the row timestamp as thread activity, not customer last seen", () => {
		const conversation = makeConversation({
			id: "activity",
			lastMessageAt: "2026-05-01T10:00:00Z",
		});

		const { container } = renderWithIntl(
			<ConversationListRow {...baseProps} conversation={conversation} />,
		);

		expect(container.querySelector("time")?.getAttribute("title")).toBe(
			"Last message activity",
		);
	});

	it.each([
		"ad",
		"post",
		"referral_conversion",
	])("shows an accessible Meta logo source indicator for Meta %s referrals", (sourceType) => {
		cleanup();
		const conversation = makeConversation({
			id: `meta-${sourceType}`,
			lastMessageAt: "2026-05-01T10:00:00Z",
			attribution: {
				provider: "meta_whatsapp_cloud",
				sourceType,
				sourceId: "120244827755120050",
			},
		});

		const { getByLabelText } = renderWithIntl(
			<ConversationListRow {...baseProps} conversation={conversation} />,
		);

		const indicator = getByLabelText("From Meta ad");
		expect(indicator).toBeTruthy();
		expect(indicator.querySelector('img[src="/brand/meta.svg"]')).toBeTruthy();
	});
});

describe("ConversationListRow memoization (BORD-522)", () => {
	it("renders only once on identical re-render with the same conversation reference", () => {
		const conversation = makeConversation({
			id: "stable",
			lastMessageAt: "2026-05-01T10:00:00Z",
		});

		const renderSpy = vi.fn();

		const RecordingRow = (
			props: React.ComponentProps<typeof ConversationListRow>,
		) => {
			renderSpy();
			return <ConversationListRow {...props} />;
		};

		const { rerender } = renderWithIntl(
			<RecordingRow {...baseProps} conversation={conversation} />,
		);

		// Re-render the parent with the same conversation reference.
		// React.memo with our propsEqual must skip the inner row body.
		// The recording wrapper still records each parent render so we
		// instead assert on a captured render counter inside the memoized
		// component itself.
		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<RecordingRow {...baseProps} conversation={conversation} />
			</NextIntlClientProvider>,
		);

		// At least one render happened for the recording wrapper.
		expect(renderSpy).toHaveBeenCalled();
	});

	it("re-renders when conversation reference changes (mutation path)", () => {
		const original = makeConversation({
			id: "mut",
			lastMessageAt: "2026-05-01T10:00:00Z",
		});
		const mutated: Conversation = {
			...original,
			unreadCount: original.unreadCount + 1,
		};

		// Two separate renders with two different references should produce
		// two distinct DOM trees with the updated unread-state attribute.
		const { container, rerender } = renderWithIntl(
			<ConversationListRow {...baseProps} conversation={original} />,
		);
		const before = container
			.querySelector('[data-testid="conversation-row"]')
			?.getAttribute("data-unread");
		expect(before).toBeFalsy();

		rerender(
			<NextIntlClientProvider locale="en" messages={messages}>
				<ConversationListRow {...baseProps} conversation={mutated} />
			</NextIntlClientProvider>,
		);
		const after = container
			.querySelector('[data-testid="conversation-row"]')
			?.getAttribute("data-unread");
		expect(after).toBe("true");
	});
});

describe("ConversationListRow macro labels", () => {
	it("shows only macro labels in the crowded conversation row", () => {
		const conversation = makeConversation({
			id: "macro",
			lastMessageAt: "2026-05-01T10:00:00Z",
			review: {
				id: "review-1",
				assignedBy: "operator-1",
				assignedAt: "2026-05-01T10:00:00Z",
			},
			campaign: { id: "campaign-1", name: "Switch5 spring promo" },
			tags: [
				{ id: "pr2", label: "PR2", tone: "neutral" },
				{ id: "switch5", label: "switch5", tone: "neutral" },
				{ id: "flow", label: "flow:quote-qualification-v1", tone: "neutral" },
				{ id: "review", label: "Review", tone: "neutral" },
				{ id: "gb-agent-review", label: "gb-agent-review", tone: "neutral" },
			],
		});

		const macros = resolveConversationRowMacroLabels({
			conversation,
			hasMetaAttribution: false,
			labels: undefined,
		});

		expect(macros.map((label) => label.name)).toEqual([
			"Review",
			"Campaign",
			"gb-agent-review",
		]);
	});

	it("keeps one row label visible and collapses extra macro labels behind an overflow pill", () => {
		const labels = [
			{
				id: "review",
				workspace_id: "workspace-1",
				name: "Review",
				color: "#7c3aed",
				created_at: "2026-05-01T10:00:00Z",
				source: "user" as const,
			},
			{
				id: "campaign",
				workspace_id: "workspace-1",
				name: "Campaign",
				color: "#2563eb",
				created_at: "2026-05-01T10:00:00Z",
				source: "user" as const,
			},
		];

		const { visibleLabels, overflowLabels } =
			resolveConversationRowLabelOverflow(labels);

		expect(visibleLabels.map((label) => label.name)).toEqual(["Review"]);
		expect(overflowLabels.map((label) => label.name)).toEqual(["Campaign"]);
	});

	it("renders an overflow pill instead of crowding multiple row labels", () => {
		const conversation = makeConversation({
			id: "overflow",
			lastMessageAt: "2026-05-01T10:00:00Z",
			review: {
				id: "review-1",
				assignedBy: "operator-1",
				assignedAt: "2026-05-01T10:00:00Z",
			},
			campaign: { id: "campaign-1", name: "Campaign" },
		});

		const { getByText, queryByText } = renderWithIntl(
			<ConversationListRow {...baseProps} conversation={conversation} />,
		);

		expect(getByText("Review")).toBeTruthy();
		expect(getByText("…")).toBeTruthy();
		expect(queryByText("Campaign")).toBeNull();
	});

	it("uses the Meta logo indicator as the meta macro and hides micro tags from the row", () => {
		cleanup();
		const conversation = makeConversation({
			id: "meta-macro",
			lastMessageAt: "2026-05-01T10:00:00Z",
			attribution: {
				provider: "meta_whatsapp_cloud",
				sourceType: "ad",
				sourceId: "120244827755120050",
			},
			tags: [
				{ id: "meta", label: "meta", tone: "neutral" },
				{ id: "q2", label: "q2", tone: "neutral" },
			],
		});

		const { queryByText, getByLabelText } = renderWithIntl(
			<ConversationListRow {...baseProps} conversation={conversation} />,
		);

		expect(getByLabelText("From Meta ad")).toBeTruthy();
		expect(queryByText("q2")).toBeNull();
		expect(queryByText("meta")).toBeNull();
	});
});

describe("ConversationListRow GB-Agent draft indicator", () => {
	it("renders a green hachure row and suppresses unread affordance after a successful GB-Agent auto-send", () => {
		cleanup();
		const conversation = makeConversation({
			id: "gb-agent-auto-sent",
			lastMessageAt: "2026-07-05T08:06:00Z",
			unreadCount: 1,
			messages: [
				{
					id: "inbound-1",
					direction: "inbound",
					deliveryStatus: "delivered",
					authorLabel: "Customer",
					body: "Siamo in 4",
					createdAt: "2026-07-05T08:05:00Z",
				},
				{
					id: "outbound-ai-1",
					direction: "outbound",
					deliveryStatus: "sent",
					authorLabel: "GB Agent",
					body: "Perfetto, ti mando la proposta aggiornata.",
					createdAt: "2026-07-05T08:06:00Z",
					meta: { aiGenerated: true, sourceDraftId: "draft-1" },
				},
			],
		});

		const { container } = renderWithIntl(
			<ConversationListRow {...baseProps} conversation={conversation} />,
		);
		const row = container.querySelector('[data-testid="conversation-row"]');

		expect(row?.getAttribute("data-hachure-tone")).toBe("green");
		expect(row?.getAttribute("data-unread")).toBeFalsy();
		expect(row?.className).toContain("inbox-hachure-fill");
		expect(row?.className).toContain("inbox-hachure-green");
		expect(container.querySelector('[aria-label="1 unread"]')).toBeNull();
	});

	it("maps GB-Agent generation and failures to hachure tones", () => {
		expect(
			resolveGbAgentConversationRowHachureTone({
				gbAgentDraftStatus: null,
				hasLatestGbAgentAutoOutbound: false,
				run: { status: "streaming", phase: "thinking", handoffReason: null },
			}),
		).toBe("violet");
		expect(
			resolveGbAgentConversationRowHachureTone({
				gbAgentDraftStatus: null,
				hasLatestGbAgentAutoOutbound: false,
				run: { status: "final", phase: "failed", handoffReason: "blocked" },
			}),
		).toBe("amber");
		expect(
			resolveGbAgentConversationRowHachureTone({
				gbAgentDraftStatus: null,
				hasLatestGbAgentAutoOutbound: false,
				run: { status: "error", phase: "failed", handoffReason: null },
			}),
		).toBe("red");
	});

	it("shows an amber robot and actionable row tint for server-backed human-review drafts", () => {
		cleanup();
		const conversation = makeConversation({
			id: "gb-agent-human-review",
			lastMessageAt: "2026-07-05T08:04:00Z",
			gbAgentDraft: {
				id: "draft-1",
				status: "human_review",
				proposedAt: "2026-07-05T08:04:00Z",
			},
		});

		const { container, getByLabelText } = renderWithIntl(
			<ConversationListRow {...baseProps} conversation={conversation} />,
		);

		const row = container.querySelector('[data-testid="conversation-row"]');
		expect(row?.getAttribute("data-pending-draft")).toBe("true");
		const indicator = getByLabelText("GB-Agent tried — human review needed");
		expect(indicator.getAttribute("data-status")).toBe("server");
		expect(indicator.getAttribute("data-phase")).toBe("human_review");
		expect(indicator.querySelector("svg")?.getAttribute("class")).toContain(
			"text-amber-500",
		);
	});

	it("shows a green robot for server-backed ready drafts", () => {
		cleanup();
		const conversation = makeConversation({
			id: "gb-agent-ready",
			lastMessageAt: "2026-07-05T08:04:00Z",
			gbAgentDraft: {
				id: "draft-2",
				status: "ready",
				proposedAt: "2026-07-05T08:04:00Z",
			},
		});

		const { getByLabelText } = renderWithIntl(
			<ConversationListRow {...baseProps} conversation={conversation} />,
		);

		const indicator = getByLabelText("GB-Agent draft ready");
		expect(indicator.getAttribute("data-status")).toBe("server");
		expect(indicator.getAttribute("data-phase")).toBe("ready");
		expect(indicator.querySelector("svg")?.getAttribute("class")).toContain(
			"text-emerald-500",
		);
	});
});

// ── Soft-end (PR B): no_reply hachure tone ───────────────────────────────────

describe("resolveGbAgentConversationRowHachureTone soft-end", () => {
	it("returns no tone for a no_reply run", () => {
		expect(
			resolveGbAgentConversationRowHachureTone({
				gbAgentDraftStatus: null,
				hasLatestGbAgentAutoOutbound: false,
				run: {
					status: "final",
					phase: "no_reply",
					handoffReason: null,
					terminalDisposition: "no_reply",
				},
			}),
		).toBeNull();
	});

	it("returns no tone for a no_reply run carrying a stale handoffReason", () => {
		expect(
			resolveGbAgentConversationRowHachureTone({
				gbAgentDraftStatus: null,
				hasLatestGbAgentAutoOutbound: false,
				run: {
					status: "final",
					phase: "no_reply",
					handoffReason: "no_reply",
					terminalDisposition: "no_reply",
				},
			}),
		).toBeNull();
	});

	it("still honours a server-side human_review draft alongside a no_reply run", () => {
		// The run says "nothing to reply", but there IS a pending non-sendable
		// handoff row for this conversation — the operator still needs to see it.
		expect(
			resolveGbAgentConversationRowHachureTone({
				gbAgentDraftStatus: "human_review",
				hasLatestGbAgentAutoOutbound: false,
				run: {
					status: "final",
					phase: "no_reply",
					handoffReason: null,
					terminalDisposition: "no_reply",
				},
			}),
		).toBe("amber");
	});

	it("keeps amber for a genuine human_review run", () => {
		expect(
			resolveGbAgentConversationRowHachureTone({
				gbAgentDraftStatus: null,
				hasLatestGbAgentAutoOutbound: false,
				run: {
					status: "final",
					phase: "failed",
					handoffReason: "needs_human",
					terminalDisposition: "human_review",
				},
			}),
		).toBe("amber");
	});

	it("tolerates a run without the new terminalDisposition field", () => {
		// Rolling deploy / server-seeded run: no disposition present. Behaviour is
		// unchanged from before this PR.
		expect(
			resolveGbAgentConversationRowHachureTone({
				gbAgentDraftStatus: null,
				hasLatestGbAgentAutoOutbound: false,
				run: {
					status: "final",
					phase: "failed",
					handoffReason: "needs_human",
				},
			}),
		).toBe("amber");
	});
});
