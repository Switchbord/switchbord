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
	observeConversationListViewportAnchor,
	resolveConversationListAnchorChange,
	resolveConversationListInitialItemCount,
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

describe("resolveConversationListAnchorChange", () => {
	const scopeKey = "all";

	it("preserves an off-top anchor and surfaces newer work inserted above it", () => {
		expect(
			resolveConversationListAnchorChange({
				anchorId: "c",
				currentIds: ["new", "a", "b", "c", "d"],
				isAtTop: false,
				previousIds: ["a", "b", "c", "d"],
				previousScopeKey: scopeKey,
				scopeKey,
			}),
		).toEqual({
			anchorIndex: 3,
			hasNewItemsAbove: true,
			shouldPreserve: true,
		});
	});

	it("detects a promotion above the anchor even when item zero is unchanged", () => {
		expect(
			resolveConversationListAnchorChange({
				anchorId: "c",
				currentIds: ["a", "x", "b", "c", "d"],
				isAtTop: false,
				previousIds: ["a", "b", "c", "d", "x"],
				previousScopeKey: scopeKey,
				scopeKey,
			}),
		).toEqual({
			anchorIndex: 3,
			hasNewItemsAbove: true,
			shouldPreserve: true,
		});
	});

	it("preserves visual position without advertising work for a pure removal above", () => {
		expect(
			resolveConversationListAnchorChange({
				anchorId: "c",
				currentIds: ["b", "c", "d"],
				isAtTop: false,
				previousIds: ["a", "b", "c", "d"],
				previousScopeKey: scopeKey,
				scopeKey,
			}),
		).toEqual({
			anchorIndex: 1,
			hasNewItemsAbove: false,
			shouldPreserve: true,
		});
	});

	it("does not preserve or badge when top-of-list or user scope changed", () => {
		for (const input of [
			{ isAtTop: true, previousScopeKey: scopeKey, scopeKey },
			{ isAtTop: false, previousScopeKey: scopeKey, scopeKey: "unread" },
		]) {
			expect(
				resolveConversationListAnchorChange({
					anchorId: "c",
					currentIds: ["new", "a", "b", "c"],
					previousIds: ["a", "b", "c"],
					...input,
				}),
			).toEqual({
				anchorIndex: -1,
				hasNewItemsAbove: false,
				shouldPreserve: false,
			});
		}
	});
});

describe("observeConversationListViewportAnchor", () => {
	it("refreshes the visible anchor on every scroll even without a Virtuoso range change", () => {
		const scroller = document.createElement("div");
		const first = document.createElement("div");
		const second = document.createElement("div");
		first.dataset.conversationId = "first";
		second.dataset.conversationId = "second";
		scroller.append(first, second);
		let scrollTop = 60;
		Object.defineProperty(scroller, "scrollTop", {
			get: () => scrollTop,
		});
		vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue({
			top: 0,
			bottom: 100,
		} as DOMRect);
		vi.spyOn(first, "getBoundingClientRect").mockImplementation(
			() => ({ top: -scrollTop, bottom: 40 - scrollTop }) as DOMRect,
		);
		vi.spyOn(second, "getBoundingClientRect").mockImplementation(
			() => ({ top: 40 - scrollTop, bottom: 100 - scrollTop }) as DOMRect,
		);
		const onAnchor = vi.fn();
		const stop = observeConversationListViewportAnchor(scroller, onAnchor);

		expect(onAnchor).toHaveBeenLastCalledWith({ id: "second", offset: -20 });
		scrollTop = 20;
		scroller.dispatchEvent(new Event("scroll"));
		expect(onAnchor).toHaveBeenLastCalledWith({ id: "first", offset: -20 });
		stop();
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
