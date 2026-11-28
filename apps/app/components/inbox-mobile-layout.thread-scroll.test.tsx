/**
 * Mobile inbox thread scrolling. The mobile thread uses the same
 * InboxThreadMessageList as desktop, one per conversation: it opens on the
 * latest (or remembered) message, follows new messages at the bottom, leaves
 * a scrolled-up reader alone and shows the scroll-to-bottom button.
 *
 * As in thread-message-list.test.tsx, react-virtuoso is replaced by a thin
 * fake (jsdom has no layout) and scroll metrics are mocked on its scroller.
 */
import type { Conversation, Message } from "@repo/domain";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../messages/en.json";
import { useInboxThreadScrollStore } from "../stores/inbox-thread-scroll-store";
import { INBOX_MOBILE_COMPOSER_CLASS } from "./inbox/layout-classes";

const virtuoso = vi.hoisted(() => ({
	props: null as null | Record<string, unknown>,
	mounts: [] as string[],
	scrollToIndex: vi.fn(),
}));

vi.mock("react-virtuoso", async () => {
	const React = await import("react");
	type FakeProps = {
		readonly data?: readonly unknown[];
		readonly totalCount?: number;
		readonly firstItemIndex?: number;
		readonly computeItemKey?: (index: number, item: unknown) => string;
		readonly itemContent: (index: number, item: unknown) => ReactNode;
		readonly scrollerRef?: (element: HTMLElement | null) => void;
		readonly components?: {
			readonly Header?: (props: { context?: unknown }) => ReactNode;
			readonly Footer?: (props: { context?: unknown }) => ReactNode;
		};
		readonly context?: unknown;
	};
	const Virtuoso = React.forwardRef<unknown, FakeProps>((props, ref) => {
		virtuoso.props = props as unknown as Record<string, unknown>;
		React.useImperativeHandle(ref, () => ({
			scrollToIndex: (...args: unknown[]) => virtuoso.scrollToIndex(...args),
		}));
		const firstKey = props.computeItemKey?.(0, props.data?.[0]) ?? "";
		React.useEffect(() => {
			virtuoso.mounts.push(firstKey);
		}, [firstKey]);
		const first = props.firstItemIndex ?? 0;
		const Header = props.components?.Header;
		const Footer = props.components?.Footer;
		return (
			<div
				data-testid="virtuoso-scroller"
				ref={(element) => props.scrollerRef?.(element)}
			>
				{Header ? <Header context={props.context} /> : null}
				{(props.data ?? []).map((item, index) => (
					<div
						key={props.computeItemKey?.(first + index, item) ?? index}
						data-index={index}
					>
						{props.itemContent(first + index, item)}
					</div>
				))}
				{Footer ? <Footer context={props.context} /> : null}
			</div>
		);
	});
	return { Virtuoso };
});

import { InboxMobileLayout } from "./inbox-mobile-layout";

const ROW_HEIGHT = 100;
const VIEWPORT_HEIGHT = 500;

const buildMessages = (prefix: string, count: number): Message[] =>
	Array.from({ length: count }, (_, index) => ({
		id: `${prefix}-${index}`,
		direction: index % 2 === 0 ? "inbound" : "outbound",
		deliveryStatus: "delivered",
		authorLabel: index % 2 === 0 ? "Customer" : "Operator",
		body: `${prefix} message ${index}`,
		createdAt: new Date(
			Date.parse("2026-11-20T09:00:00.000Z") + index * 60_000,
		).toISOString(),
	}));

const conversation = (
	id: string,
	name: string,
	thread: Message[],
): Conversation => ({
	id,
	channel: { id: "channel-1", provider: "meta_whatsapp_cloud" },
	contact: {
		id: `contact-${id}`,
		externalReferenceId: `external-${id}`,
		name,
		phoneNumber: "+100000000",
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
	lastMessageAt: thread[thread.length - 1]?.createdAt ?? "2026-11-20T09:00:00Z",
	serviceWindowClosesAt: "2026-12-01T00:00:00Z",
	serviceWindowState: "open",
	tags: [],
	notes: [],
	quickActions: [],
	messages: thread,
});

const Layout = ({
	conversations,
}: {
	readonly conversations: Conversation[];
}) => (
	<NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
		<InboxMobileLayout conversations={conversations} templates={[]} />
	</NextIntlClientProvider>
);

const rowCount = () =>
	(virtuoso.props?.data as readonly unknown[] | undefined)?.length ?? 0;
const bottomScrollTop = () => rowCount() * ROW_HEIGHT - VIEWPORT_HEIGHT;
const scroller = () => screen.getByTestId("virtuoso-scroller");
/** A finger drag on the thread: touchstart, then the scroll it causes. */
const scrollTo = (top: number) => {
	const element = scroller();
	fireEvent.touchStart(element);
	act(() => {
		element.scrollTop = top;
		fireEvent.scroll(element);
	});
};
const scrollButton = () => screen.queryByTestId("thread-scroll-to-bottom");
const openChat = (name: string) => {
	fireEvent.click(screen.getAllByText(name)[0] as HTMLElement);
};
const backToList = () => {
	fireEvent.click(screen.getByLabelText("Back to list"));
};

beforeEach(() => {
	virtuoso.props = null;
	virtuoso.mounts = [];
	virtuoso.scrollToIndex.mockReset();
	useInboxThreadScrollStore.setState({ positions: {} });
	Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
		configurable: true,
		get(this: HTMLElement) {
			return this.dataset.testid === "virtuoso-scroller"
				? rowCount() * ROW_HEIGHT
				: 0;
		},
	});
	Object.defineProperty(HTMLElement.prototype, "clientHeight", {
		configurable: true,
		get(this: HTMLElement) {
			return this.dataset.testid === "virtuoso-scroller" ? VIEWPORT_HEIGHT : 0;
		},
	});
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
		function (this: HTMLElement) {
			if (this.dataset.testid === "virtuoso-scroller") {
				return { top: 0, bottom: VIEWPORT_HEIGHT } as DOMRect;
			}
			const rowWrapper = this.closest<HTMLElement>("[data-index]");
			const list = this.closest<HTMLElement>(
				"[data-testid='virtuoso-scroller']",
			);
			if (!rowWrapper || !list) return { top: 0, bottom: 0 } as DOMRect;
			const top =
				Number(rowWrapper.dataset.index) * ROW_HEIGHT - list.scrollTop;
			return { top, bottom: top + ROW_HEIGHT } as DOMRect;
		},
	);
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
	Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
	Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
});

describe("Mobile inbox thread scrolling", () => {
	it("opens a chat on its latest message, inside a relative region above the composer", () => {
		render(
			<Layout
				conversations={[
					conversation("conv-a", "Alma Rivers", buildMessages("a", 20)),
				]}
			/>,
		);
		openChat("Alma Rivers");
		expect(virtuoso.props?.initialTopMostItemIndex).toEqual({
			index: "LAST",
			align: "end",
		});
		// The old mobile thread was a plain overflow list that started at
		// scrollTop 0 — the first message.
		const region = scroller().parentElement as HTMLElement;
		expect(region.className.split(/\s+/)).toEqual(
			expect.arrayContaining(["relative", "overflow-hidden"]),
		);
		// p-3 padding lives inside the scroller as Header/Footer spacers.
		expect(
			scroller().querySelectorAll(":scope > [aria-hidden='true'].h-3"),
		).toHaveLength(2);
	});

	it("gives every conversation its own list and restores where you left off", () => {
		const threadA = buildMessages("a", 20);
		render(
			<Layout
				conversations={[
					conversation("conv-a", "Alma Rivers", threadA),
					conversation("conv-b", "Bruno Stone", buildMessages("b", 20)),
				]}
			/>,
		);
		openChat("Alma Rivers");
		scrollTo(bottomScrollTop());
		// Scroll up: row 7 (a date separator is row 0) is the first visible row.
		scrollTo(730);
		expect(scrollButton()).not.toBeNull();

		backToList();
		openChat("Bruno Stone");
		expect(virtuoso.props?.initialTopMostItemIndex).toEqual({
			index: "LAST",
			align: "end",
		});
		expect(virtuoso.mounts).toEqual(["date-2026-11-20", "date-2026-11-20"]);
		expect(useInboxThreadScrollStore.getState().positions["conv-a"]).toEqual(
			expect.objectContaining({ anchorKey: "a-6", anchorOffset: -30 }),
		);
		// Bruno's chat starts at the bottom, so no button.
		expect(scrollButton()).toBeNull();

		backToList();
		openChat("Alma Rivers");
		expect(virtuoso.props?.initialTopMostItemIndex).toEqual({
			index: 7,
			align: "start",
			offset: 30,
		});
		expect(scrollButton()).not.toBeNull();
	});

	it("leaves a scrolled-up reader alone and counts new messages on the button", () => {
		const threadA = buildMessages("a", 20);
		const { rerender } = render(
			<Layout
				conversations={[conversation("conv-a", "Alma Rivers", threadA)]}
			/>,
		);
		openChat("Alma Rivers");
		scrollTo(bottomScrollTop());
		scrollTo(400);
		virtuoso.scrollToIndex.mockClear();

		// Three customer messages (the badge counts incoming messages).
		const more = buildMessages("a", 23)
			.slice(20)
			.map((message) => ({ ...message, direction: "inbound" as const }));
		rerender(
			<Layout
				conversations={[
					conversation("conv-a", "Alma Rivers", [...threadA, ...more]),
				]}
			/>,
		);
		expect(virtuoso.scrollToIndex).not.toHaveBeenCalled();
		expect(
			screen.getByTestId("thread-scroll-to-bottom-count").textContent,
		).toBe("3");
		const button = scrollButton() as HTMLElement;
		expect(button.getAttribute("aria-label")).toBe(
			"Scroll to latest message, 3 new messages",
		);
		// Clear of the composer and the safe area: it floats inside the message
		// region (which ends above the composer), not in the composer itself.
		expect(button.className).toContain("bottom-3");
		expect(button.className).toContain("env(safe-area-inset-right)");
		const composer = Array.from(document.querySelectorAll("div")).find(
			(element) => element.className === INBOX_MOBILE_COMPOSER_CLASS,
		);
		expect(composer).toBeDefined();
		expect(composer?.contains(button)).toBe(false);
		expect(scroller().parentElement?.contains(button)).toBe(true);

		fireEvent.click(button);
		expect(virtuoso.scrollToIndex).toHaveBeenLastCalledWith({
			index: "LAST",
			align: "end",
			behavior: "smooth",
		});
		expect(scrollButton()).toBeNull();
	});

	it("follows new messages while at the bottom", () => {
		const threadA = buildMessages("a", 20);
		const { rerender } = render(
			<Layout
				conversations={[conversation("conv-a", "Alma Rivers", threadA)]}
			/>,
		);
		openChat("Alma Rivers");
		scrollTo(bottomScrollTop());
		rerender(
			<Layout
				conversations={[
					conversation("conv-a", "Alma Rivers", [
						...threadA,
						...buildMessages("a", 21).slice(20),
					]),
				]}
			/>,
		);
		expect(
			(virtuoso.props?.followOutput as (atBottom: boolean) => unknown)(true),
		).toBe("smooth");
		expect(scrollButton()).toBeNull();
	});
});
