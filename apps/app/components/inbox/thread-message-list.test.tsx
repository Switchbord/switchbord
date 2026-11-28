/**
 * Inbox thread scroll behavior (open at latest / restore, follow, the
 * WhatsApp-style scroll-to-bottom button).
 *
 * jsdom has no layout, so react-virtuoso is replaced by a thin fake that
 * renders every row, hands its scroller to `scrollerRef` and records the
 * props and imperative calls the thread list makes. Scroll metrics are
 * mocked on that scroller (fixed 100px rows in a 500px viewport), the way the
 * sidebar virtualization tests mock `scrollTop` / `getBoundingClientRect`.
 */
import type { Message } from "@repo/domain";
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NextIntlClientProvider } from "next-intl";
import { type ReactNode, StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../messages/en.json";
import { useInboxThreadScrollStore } from "../../stores/inbox-thread-scroll-store";
import type { MessageRenderItem } from "./media-grouping";
import {
	getThreadItemKey,
	THREAD_FIRST_ITEM_INDEX_BASE,
} from "./scroll-helpers";

const virtuoso = vi.hoisted(() => ({
	props: null as null | Record<string, unknown>,
	mounts: 0,
	scrollToIndex: vi.fn(),
}));

vi.mock("react-virtuoso", async () => {
	const React = await import("react");
	type FakeProps = {
		readonly data: readonly unknown[];
		readonly firstItemIndex?: number;
		readonly computeItemKey: (index: number, item: unknown) => string;
		readonly itemContent: (index: number, item: unknown) => ReactNode;
		readonly scrollerRef?: (element: HTMLElement | null) => void;
		readonly className?: string;
	};
	const Virtuoso = React.forwardRef<unknown, FakeProps>((props, ref) => {
		virtuoso.props = props as unknown as Record<string, unknown>;
		React.useImperativeHandle(ref, () => ({
			scrollToIndex: (...args: unknown[]) => virtuoso.scrollToIndex(...args),
		}));
		React.useEffect(() => {
			virtuoso.mounts += 1;
		}, []);
		const first = props.firstItemIndex ?? 0;
		return (
			// Like Virtuoso's scroller, focusable (tabIndex 0).
			<div
				data-testid="virtuoso-scroller"
				ref={(element) => props.scrollerRef?.(element)}
				// biome-ignore lint/a11y/noNoninteractiveTabindex: mirrors Virtuoso's focusable scroller
				tabIndex={0}
			>
				{props.data.map((item, index) => (
					<div
						key={props.computeItemKey(first + index, item)}
						data-index={index}
					>
						{props.itemContent(first + index, item)}
					</div>
				))}
			</div>
		);
	});
	return { Virtuoso };
});

import { InboxThreadMessageList } from "./thread-message-list";

const ROW_HEIGHT = 100;
const VIEWPORT_HEIGHT = 500;

const message = (
	id: string,
	minute: number,
	direction: Message["direction"] = "inbound",
): MessageRenderItem => ({
	kind: "message",
	message: {
		id,
		direction,
		deliveryStatus: "delivered",
		authorLabel: direction === "inbound" ? "Customer" : "Operator",
		body: `Body ${id}`,
		createdAt: new Date(
			Date.parse("2026-11-20T09:00:00.000Z") + minute * 60_000,
		).toISOString(),
	},
	isRunStart: true,
	isRunEnd: true,
});

/** A date separator followed by `count` messages `${prefix}-0…`. */
const thread = (prefix: string, count: number): MessageRenderItem[] => [
	{ kind: "date-separator", key: "2026-11-20", label: "Today" },
	...Array.from({ length: count }, (_, index) =>
		message(`${prefix}-${index}`, index),
	),
];

const renderItem = (item: MessageRenderItem) => (
	<span>{getThreadItemKey(item)}</span>
);

const Pane = ({
	conversationId,
	items,
	searchAnchorIndex,
	onSearchAnchorHandled,
}: {
	readonly conversationId: string;
	readonly items: readonly MessageRenderItem[];
	readonly searchAnchorIndex?: number | null;
	readonly onSearchAnchorHandled?: () => void;
}) => (
	<NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
		<div className="relative">
			{/* Mirrors InboxWorkspace: one list per conversation. */}
			<InboxThreadMessageList
				key={conversationId}
				conversationId={conversationId}
				items={items}
				renderItem={renderItem}
				searchAnchorIndex={searchAnchorIndex}
				onSearchAnchorHandled={onSearchAnchorHandled}
			/>
		</div>
	</NextIntlClientProvider>
);

const scroller = () => screen.getByTestId("virtuoso-scroller");

/** Rows rendered by the (fake) list; each one is ROW_HEIGHT tall. */
const rowCount = () =>
	(virtuoso.props?.data as readonly unknown[] | undefined)?.length ?? 0;

/** A programmatic scroll (Virtuoso positioning the list). */
const scrollProgrammatically = (top: number) => {
	const element = scroller();
	act(() => {
		element.scrollTop = top;
		fireEvent.scroll(element);
	});
};

/** The operator scrolling: a wheel gesture, then the scroll it causes. */
const scrollTo = (top: number) => {
	fireEvent.wheel(scroller());
	scrollProgrammatically(top);
};

const bottomScrollTop = () => rowCount() * ROW_HEIGHT - VIEWPORT_HEIGHT;

/** What Virtuoso does after mount: land on the latest message. */
const settleAtBottom = () => scrollProgrammatically(bottomScrollTop());

const initialLocation = () => virtuoso.props?.initialTopMostItemIndex;
const scrollButton = () => screen.queryByTestId("thread-scroll-to-bottom");

beforeEach(() => {
	virtuoso.props = null;
	virtuoso.mounts = 0;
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

describe("InboxThreadMessageList — opening and switching conversations", () => {
	it("opens a conversation on its latest message", () => {
		render(<Pane conversationId="conv-a" items={thread("a", 20)} />);
		expect(initialLocation()).toEqual({ index: "LAST", align: "end" });
		expect(scrollButton()).toBeNull();
	});

	it("switching back to a chat left at the bottom lands at the bottom, never the first message", () => {
		// Regression: the old pane remembered Virtuoso's first *rendered* row
		// (overscan included) on every range change, even at the bottom. For a
		// short chat that row is 0, so coming back restored the first message.
		const shortThread = thread("a", 4);
		const { rerender } = render(
			<Pane conversationId="conv-a" items={shortThread} />,
		);
		settleAtBottom();
		rerender(<Pane conversationId="conv-b" items={thread("b", 30)} />);
		expect(initialLocation()).toEqual({ index: "LAST", align: "end" });
		settleAtBottom();
		rerender(<Pane conversationId="conv-a" items={shortThread} />);
		expect(initialLocation()).toEqual({ index: "LAST", align: "end" });
		expect(useInboxThreadScrollStore.getState().positions).toEqual({});
	});

	it("restores the exact row the operator was reading, per conversation id", () => {
		const threadA = thread("a", 20);
		const { rerender } = render(
			<Pane conversationId="conv-a" items={threadA} />,
		);
		settleAtBottom();
		// Scroll up: row 7 is the first visible row, 30px of it above the fold.
		scrollTo(730);

		rerender(<Pane conversationId="conv-b" items={thread("b", 20)} />);
		expect(initialLocation()).toEqual({ index: "LAST", align: "end" });
		expect(useInboxThreadScrollStore.getState().positions["conv-a"]).toEqual({
			anchorKey: getThreadItemKey(threadA[7]),
			anchorOffset: -30,
			lastSeen: {
				id: "a-19",
				createdAt: "2026-11-20T09:19:00.000Z",
			},
		});

		rerender(<Pane conversationId="conv-a" items={threadA} />);
		expect(initialLocation()).toEqual({
			index: 7,
			align: "start",
			offset: 30,
		});
		// Still scrolled up, so the button is there straight away.
		expect(scrollButton()).not.toBeNull();
		// conv-b was left at the bottom: nothing remembered for it.
		expect(
			useInboxThreadScrollStore.getState().positions["conv-b"],
		).toBeUndefined();
	});

	it("restores once the remembered row arrives after a one-row preview", () => {
		const full = thread("a", 20);
		useInboxThreadScrollStore
			.getState()
			.rememberThreadScrollPosition("conv-a", {
				anchorKey: getThreadItemKey(full[5]),
				anchorOffset: 0,
				lastSeen: null,
			});
		const preview = [full[0], full[full.length - 1]];
		const { rerender } = render(
			<Pane conversationId="conv-a" items={preview} />,
		);
		expect(initialLocation()).toEqual({ index: "LAST", align: "end" });
		rerender(<Pane conversationId="conv-a" items={full} />);
		expect(virtuoso.scrollToIndex).toHaveBeenLastCalledWith({
			index: 5,
			align: "start",
			offset: 0,
			behavior: "auto",
		});
		expect(scrollButton()).not.toBeNull();
	});

	it("keeps the latest message in view when history materializes above while at the bottom", () => {
		const full = thread("a", 20);
		const preview = [full[0], full[full.length - 1]];
		const { rerender } = render(
			<Pane conversationId="conv-a" items={preview} />,
		);
		settleAtBottom();
		rerender(<Pane conversationId="conv-a" items={full} />);
		expect(virtuoso.scrollToIndex).toHaveBeenLastCalledWith({
			index: "LAST",
			align: "end",
			behavior: "auto",
		});
		expect(scrollButton()).toBeNull();
	});

	it("survives StrictMode's double mount without overwriting the remembered row", () => {
		const threadA = thread("a", 20);
		const remembered = {
			anchorKey: getThreadItemKey(threadA[9]),
			anchorOffset: -10,
			lastSeen: null,
		};
		useInboxThreadScrollStore
			.getState()
			.rememberThreadScrollPosition("conv-a", remembered);
		render(
			<StrictMode>
				<Pane conversationId="conv-a" items={threadA} />
			</StrictMode>,
		);
		expect(initialLocation()).toEqual({
			index: 9,
			align: "start",
			offset: 10,
		});
		expect(useInboxThreadScrollStore.getState().positions["conv-a"]).toEqual(
			remembered,
		);
		// The scroll listener is still attached after the synthetic unmount.
		scrollTo(bottomScrollTop());
		expect(scrollButton()).toBeNull();
	});
});

describe("InboxThreadMessageList — scroll-to-bottom button", () => {
	it("appears when the operator scrolls up and hides again at the bottom", async () => {
		render(<Pane conversationId="conv-a" items={thread("a", 20)} />);
		settleAtBottom();
		expect(scrollButton()).toBeNull();

		scrollTo(600);
		const button = scrollButton();
		expect(button).not.toBeNull();
		expect(button?.getAttribute("aria-label")).toBe("Scroll to latest message");
		expect(screen.queryByTestId("thread-scroll-to-bottom-count")).toBeNull();

		// Within the 120px "near bottom" threshold counts as the bottom.
		scrollTo(bottomScrollTop() - 80);
		expect(scrollButton()).toBeNull();
	});

	it("does not appear while content grows below a pinned operator", () => {
		const items = thread("a", 20);
		const { rerender } = render(<Pane conversationId="conv-a" items={items} />);
		settleAtBottom();
		// A new message makes the list taller; Virtuoso then follows it down.
		rerender(
			<Pane conversationId="conv-a" items={[...items, message("a-20", 20)]} />,
		);
		scrollTo(bottomScrollTop() - 200);
		scrollTo(bottomScrollTop());
		expect(scrollButton()).toBeNull();
	});

	it("counts new messages that arrive while scrolled up, without moving the view", () => {
		const items = thread("a", 20);
		const { rerender } = render(<Pane conversationId="conv-a" items={items} />);
		settleAtBottom();
		scrollTo(400);
		virtuoso.scrollToIndex.mockClear();

		rerender(
			<Pane
				conversationId="conv-a"
				items={[...items, message("a-20", 20), message("a-21", 21)]}
			/>,
		);
		expect(
			screen.getByTestId("thread-scroll-to-bottom-count").textContent,
		).toBe("2");
		expect(scrollButton()?.getAttribute("aria-label")).toBe(
			"Scroll to latest message, 2 new messages",
		);
		// Incoming messages never yank a scrolled-up operator.
		expect(virtuoso.scrollToIndex).not.toHaveBeenCalled();
		expect(
			(virtuoso.props?.followOutput as (atBottom: boolean) => unknown)(true),
		).toBe(false);
	});

	it("scrolls smoothly to the bottom on click and clears the count", async () => {
		const items = thread("a", 20);
		const { rerender } = render(<Pane conversationId="conv-a" items={items} />);
		settleAtBottom();
		scrollTo(300);
		rerender(
			<Pane conversationId="conv-a" items={[...items, message("a-20", 20)]} />,
		);
		expect(
			screen.getByTestId("thread-scroll-to-bottom-count").textContent,
		).toBe("1");

		await userEvent.click(scrollButton() as HTMLElement);
		expect(virtuoso.scrollToIndex).toHaveBeenLastCalledWith({
			index: "LAST",
			align: "end",
			behavior: "smooth",
		});
		expect(scrollButton()).toBeNull();

		// The smooth scroll passes through intermediate positions on the way
		// down; the button must not flash back.
		scrollTo(900);
		scrollTo(bottomScrollTop());
		expect(scrollButton()).toBeNull();

		// Scrolling up later starts a fresh count.
		scrollTo(200);
		expect(scrollButton()).not.toBeNull();
		expect(screen.queryByTestId("thread-scroll-to-bottom-count")).toBeNull();
	});

	it("is keyboard accessible", async () => {
		const user = userEvent.setup();
		render(<Pane conversationId="conv-a" items={thread("a", 20)} />);
		settleAtBottom();
		scrollTo(300);
		const button = scrollButton() as HTMLButtonElement;
		expect(button.tagName).toBe("BUTTON");
		button.focus();
		expect(document.activeElement).toBe(button);
		await user.keyboard("{Enter}");
		expect(virtuoso.scrollToIndex).toHaveBeenLastCalledWith({
			index: "LAST",
			align: "end",
			behavior: "smooth",
		});
	});

	it("caps the badge at 99+", () => {
		const items = thread("a", 20);
		const { rerender } = render(<Pane conversationId="conv-a" items={items} />);
		settleAtBottom();
		scrollTo(0);
		rerender(
			<Pane
				conversationId="conv-a"
				items={[
					...items,
					...Array.from({ length: 120 }, (_, index) =>
						message(`new-${index}`, 10 + index),
					),
				]}
			/>,
		);
		expect(
			screen.getByTestId("thread-scroll-to-bottom-count").textContent,
		).toBe("99+");
	});
});

describe("InboxThreadMessageList — following new messages", () => {
	it("auto-sticks to the bottom for new messages while at the bottom", () => {
		const items = thread("a", 20);
		const { rerender } = render(<Pane conversationId="conv-a" items={items} />);
		settleAtBottom();
		const followOutput = virtuoso.props?.followOutput as (
			atBottom: boolean,
		) => unknown;
		expect(followOutput(true)).toBe("smooth");

		rerender(
			<Pane conversationId="conv-a" items={[...items, message("a-20", 20)]} />,
		);
		expect(
			(virtuoso.props?.followOutput as (atBottom: boolean) => unknown)(true),
		).toBe("smooth");
		expect(scrollButton()).toBeNull();
		// Appends keep the first index: Virtuoso treats them as new rows below.
		expect(virtuoso.props?.firstItemIndex).toBe(THREAD_FIRST_ITEM_INDEX_BASE);
	});

	it("re-pins when a row grows after loading (late media) at the bottom edge only", () => {
		render(<Pane conversationId="conv-a" items={thread("a", 20)} />);
		settleAtBottom();
		const grow = () =>
			act(() => {
				(virtuoso.props?.totalListHeightChanged as (height: number) => void)(
					9_999,
				);
			});

		grow();
		expect(virtuoso.scrollToIndex).toHaveBeenLastCalledWith({
			index: "LAST",
			align: "end",
			behavior: "auto",
		});

		// Nudged 60px up: still "near" the bottom, but no longer at its edge.
		virtuoso.scrollToIndex.mockClear();
		scrollTo(bottomScrollTop() - 60);
		grow();
		expect(virtuoso.scrollToIndex).not.toHaveBeenCalled();

		// Reading history: never moved.
		scrollTo(200);
		grow();
		expect(virtuoso.scrollToIndex).not.toHaveBeenCalled();
	});

	it("returns to the bottom when the operator sends while scrolled up", () => {
		const items = thread("a", 20);
		const { rerender } = render(<Pane conversationId="conv-a" items={items} />);
		settleAtBottom();
		scrollTo(300);
		rerender(
			<Pane
				conversationId="conv-a"
				items={[
					...items,
					message("local-1700000000000-abc123", 30, "outbound"),
				]}
			/>,
		);
		expect(virtuoso.scrollToIndex).toHaveBeenLastCalledWith({
			index: "LAST",
			align: "end",
			behavior: "smooth",
		});
		expect(scrollButton()).toBeNull();
	});

	it("keeps the visible rows in place when older rows are prepended", () => {
		const full = thread("a", 30);
		const tail = [full[0], ...full.slice(21)];
		const { rerender } = render(<Pane conversationId="conv-a" items={tail} />);
		settleAtBottom();
		scrollTo(100);
		virtuoso.scrollToIndex.mockClear();

		rerender(<Pane conversationId="conv-a" items={full} />);
		// 20 rows landed above the first shared message row.
		expect(virtuoso.props?.firstItemIndex).toBe(
			THREAD_FIRST_ITEM_INDEX_BASE - 20,
		);
		expect(virtuoso.scrollToIndex).not.toHaveBeenCalled();
		expect(screen.queryByTestId("thread-scroll-to-bottom-count")).toBeNull();
	});

	it("centers a message-search hit and reports it handled", () => {
		const items = thread("a", 20);
		const onHandled = vi.fn();
		const { rerender } = render(
			<Pane
				conversationId="conv-a"
				items={items}
				searchAnchorIndex={null}
				onSearchAnchorHandled={onHandled}
			/>,
		);
		settleAtBottom();
		rerender(
			<Pane
				conversationId="conv-a"
				items={items}
				searchAnchorIndex={4}
				onSearchAnchorHandled={onHandled}
			/>,
		);
		expect(virtuoso.scrollToIndex).toHaveBeenLastCalledWith({
			index: 4,
			align: "center",
			behavior: "auto",
		});
		expect(onHandled).toHaveBeenCalledTimes(1);
		expect(scrollButton()).not.toBeNull();
	});
});

describe("InboxThreadMessageList — rendering", () => {
	it("does not re-render rows when the operator scrolls", () => {
		const items = thread("a", 20);
		let rowRenders = 0;
		const countingRenderItem = (item: MessageRenderItem) => {
			rowRenders += 1;
			return <span>{getThreadItemKey(item)}</span>;
		};
		render(
			<NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
				<InboxThreadMessageList
					conversationId="conv-a"
					items={items}
					renderItem={countingRenderItem}
				/>
			</NextIntlClientProvider>,
		);
		settleAtBottom();
		const before = rowRenders;
		scrollTo(300); // leave the bottom → button appears
		scrollTo(250);
		scrollTo(bottomScrollTop()); // back → button hides
		expect(rowRenders).toBe(before);
	});
});

describe("InboxThreadMessageList — Virtuoso's own positioning after mount", () => {
	it("does not let a half-measured first pass near the bottom drop a restored position", () => {
		// Seen in headless Chrome: while restoring, Virtuoso's first pass laid
		// out a half-measured list and scrolled 28px from its "bottom".
		const threadA = thread("a", 20);
		useInboxThreadScrollStore
			.getState()
			.rememberThreadScrollPosition("conv-a", {
				anchorKey: getThreadItemKey(threadA[6]),
				anchorOffset: 0,
				lastSeen: { id: "a-17", createdAt: "2026-11-20T09:17:00.000Z" },
			});
		render(<Pane conversationId="conv-a" items={threadA} />);
		expect(
			screen.getByTestId("thread-scroll-to-bottom-count").textContent,
		).toBe("2");
		scrollProgrammatically(bottomScrollTop() - 20);
		expect(scrollButton()).not.toBeNull();
		scrollProgrammatically(600);
		// When the operator really reaches the bottom, the button goes away.
		scrollTo(bottomScrollTop());
		expect(scrollButton()).toBeNull();
	});

	it("does not treat an upward correction while opening at the bottom as the operator scrolling up", () => {
		render(<Pane conversationId="conv-a" items={thread("a", 20)} />);
		settleAtBottom();
		scrollProgrammatically(bottomScrollTop() - 400);
		expect(scrollButton()).toBeNull();
	});

	it("trusts scroll events again once the settle window has passed", () => {
		const mountedAt = Date.now();
		render(<Pane conversationId="conv-a" items={thread("a", 20)} />);
		settleAtBottom();
		vi.spyOn(Date, "now").mockReturnValue(mountedAt + 5_000);
		scrollProgrammatically(300);
		expect(scrollButton()).not.toBeNull();
	});
});

describe("InboxThreadMessageList — review fixes", () => {
	it("F3: hands focus to the list when the focused button is used", async () => {
		const user = userEvent.setup();
		render(<Pane conversationId="conv-a" items={thread("a", 20)} />);
		settleAtBottom();
		scrollTo(300);
		(scrollButton() as HTMLButtonElement).focus();
		await user.keyboard("{Enter}");
		expect(scrollButton()).toBeNull();
		expect(document.activeElement).toBe(scroller());
	});

	it("jumps instantly instead of smooth-scrolling a long way to the bottom", async () => {
		render(<Pane conversationId="conv-a" items={thread("a", 60)} />);
		settleAtBottom();
		scrollTo(0);
		await userEvent.click(scrollButton() as HTMLElement);
		expect(virtuoso.scrollToIndex).toHaveBeenLastCalledWith({
			index: "LAST",
			align: "end",
			behavior: "auto",
		});
	});

	it("F4: the server copy of the operator's own message is not a new message", () => {
		const items = thread("a", 20);
		const { rerender } = render(<Pane conversationId="conv-a" items={items} />);
		settleAtBottom();
		scrollTo(300);
		rerender(
			<Pane
				conversationId="conv-a"
				items={[...items, message("server-copy", 30, "outbound")]}
			/>,
		);
		expect(scrollButton()).not.toBeNull();
		expect(screen.queryByTestId("thread-scroll-to-bottom-count")).toBeNull();
	});

	it("F7: switching away before a pending restore applies keeps the remembered row", () => {
		const full = thread("a", 20);
		const remembered = {
			anchorKey: getThreadItemKey(full[5]),
			anchorOffset: -8,
			lastSeen: null,
		};
		useInboxThreadScrollStore
			.getState()
			.rememberThreadScrollPosition("conv-a", remembered);
		const { rerender } = render(
			<Pane conversationId="conv-a" items={[full[0], full[full.length - 1]]} />,
		);
		rerender(<Pane conversationId="conv-b" items={thread("b", 20)} />);
		expect(useInboxThreadScrollStore.getState().positions["conv-a"]).toEqual(
			remembered,
		);
	});
});

// Keep the fake honest: it must be what the component imports.
it("uses the mocked Virtuoso", () => {
	render(<Pane conversationId="conv-a" items={thread("a", 3)} />);
	expect(virtuoso.mounts).toBe(1);
});
