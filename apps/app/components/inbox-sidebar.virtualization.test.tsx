/**
 * BORD-912 — sidebar conversation list virtualization (react-virtuoso).
 *
 * jsdom cannot measure Virtuoso viewports, so these tests deliberately avoid
 * visual virtualization assertions. They cover:
 *  - the pure helpers that gate plain-vs-virtualized rendering and the
 *    initial/SSR item count, and
 *  - that the component still renders conversation rows (Virtuoso renders the
 *    initial items in jsdom because the list passes `initialItemCount`).
 */
import type { Conversation } from "@repo/domain";
import { cleanup, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import {
	CONVERSATION_LIST_INITIAL_RENDER_COUNT,
	InboxSidebar,
	resolveConversationListInitialItemCount,
	shouldShowConversationListNewItemsControl,
	shouldVirtualizeConversationList,
} from "./inbox-sidebar";

vi.mock("./message-search", () => ({
	MessageSearch: () => <input aria-label="Search conversations" />,
}));

vi.mock("@repo/design-system/components/ui/relative-time", () => ({
	RelativeTime: ({ value }: { value: string }) => <time>{value}</time>,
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

describe("shouldVirtualizeConversationList", () => {
	it("stays plain before hydration regardless of item count", () => {
		expect(
			shouldVirtualizeConversationList({ hydrated: false, itemCount: 500 }),
		).toBe(false);
		expect(
			shouldVirtualizeConversationList({ hydrated: false, itemCount: 1 }),
		).toBe(false);
	});

	it("virtualizes after hydration when there is at least one row", () => {
		expect(
			shouldVirtualizeConversationList({ hydrated: true, itemCount: 1 }),
		).toBe(true);
		expect(
			shouldVirtualizeConversationList({ hydrated: true, itemCount: 500 }),
		).toBe(true);
	});

	it("never virtualizes an empty list (empty state renders outside Virtuoso)", () => {
		expect(
			shouldVirtualizeConversationList({ hydrated: true, itemCount: 0 }),
		).toBe(false);
	});
});

describe("shouldShowConversationListNewItemsControl", () => {
	it("only offers the return-to-top control when an anchored operator is away from the top", () => {
		expect(
			shouldShowConversationListNewItemsControl({
				itemCount: 40,
				isAtTop: false,
				previousFirstId: "conversation-10",
			}),
		).toBe(true);
	});

	it("keeps normal inbox reordering at the top and ignores an unanchored list", () => {
		expect(
			shouldShowConversationListNewItemsControl({
				itemCount: 40,
				isAtTop: true,
				previousFirstId: "conversation-10",
			}),
		).toBe(false);
		expect(
			shouldShowConversationListNewItemsControl({
				itemCount: 40,
				isAtTop: false,
				previousFirstId: null,
			}),
		).toBe(false);
	});
});

describe("resolveConversationListInitialItemCount", () => {
	it("uses the full list when it is below the cap", () => {
		expect(resolveConversationListInitialItemCount(0)).toBe(0);
		expect(resolveConversationListInitialItemCount(5)).toBe(5);
		expect(
			resolveConversationListInitialItemCount(
				CONVERSATION_LIST_INITIAL_RENDER_COUNT,
			),
		).toBe(CONVERSATION_LIST_INITIAL_RENDER_COUNT);
	});

	it("caps large lists at the initial render count", () => {
		expect(resolveConversationListInitialItemCount(1000)).toBe(
			CONVERSATION_LIST_INITIAL_RENDER_COUNT,
		);
	});

	it("clamps negative counts to zero", () => {
		expect(resolveConversationListInitialItemCount(-3)).toBe(0);
	});
});

describe("InboxSidebar virtualization rendering", () => {
	const noop = () => {};

	// The app's vitest config has no globals/setup file, so testing-library's
	// automatic cleanup doesn't run — clean up manually between renders.
	afterEach(cleanup);

	it("renders conversation rows inside the virtualized list after mount", () => {
		renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "alpha",
						lastMessageAt: "2026-04-26T10:00:00Z",
					}),
					makeConversation({
						id: "beta",
						lastMessageAt: "2026-04-26T09:00:00Z",
					}),
				]}
				onSelect={noop}
				onUnreadToggle={noop}
				onUnrespondedToggle={noop}
				selectedId="alpha"
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		const rows = screen.getAllByTestId("conversation-row");
		expect(rows.length).toBe(2);
		// Row wrapper keeps the legacy list spacing.
		for (const row of rows) {
			expect(row.parentElement?.className).toContain("mb-[3px]");
		}
		// Selection highlight still flows through the isSelected prop.
		const selectedRow = rows.find((row) =>
			row.textContent?.includes("Contact alpha"),
		);
		expect(selectedRow?.getAttribute("data-selected")).toBe("true");
	});

	it("keeps the empty state when no conversations match", () => {
		renderWithIntl(
			<InboxSidebar
				conversations={[]}
				onSelect={noop}
				onUnreadToggle={noop}
				onUnrespondedToggle={noop}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={false}
			>
				<div />
			</InboxSidebar>,
		);

		expect(screen.queryAllByTestId("conversation-row")).toHaveLength(0);
		expect(screen.getByText("No conversations")).toBeTruthy();
	});

	it("renders the loading footer while more conversations stream in", () => {
		renderWithIntl(
			<InboxSidebar
				conversations={[
					makeConversation({
						id: "loading",
						lastMessageAt: "2026-04-26T10:00:00Z",
					}),
				]}
				onSelect={noop}
				onUnreadToggle={noop}
				onUnrespondedToggle={noop}
				selectedId={null}
				unreadOnly={false}
				unrespondedOnly={false}
				isLoadingMore
			>
				<div />
			</InboxSidebar>,
		);

		expect(screen.getByText("Loading…")).toBeTruthy();
	});
});
