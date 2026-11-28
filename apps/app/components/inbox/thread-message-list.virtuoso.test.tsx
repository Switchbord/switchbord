/**
 * Review findings F1, F2, R1 and R2 on the real react-virtuoso.
 *
 * The real <Virtuoso> renders here, wrapped by a recorder that keeps the
 * props it receives and the `scrollToIndex` calls made through its handle.
 * The tests call the `followOutput` function it was given directly: jsdom
 * never finishes Virtuoso's initial positioning, so Virtuoso itself never
 * consults it here. jsdom has no layout, so the
 * scroller's metrics are mocked (100px rows in a 500px viewport), and the
 * scroll events Virtuoso would cause while it positions the list are
 * dispatched by hand. The resulting positions were checked with real layout
 * in headless Chrome as well (see the PR).
 */
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { ComponentProps, Ref } from "react";
import type { VirtuosoHandle } from "react-virtuoso";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../messages/en.json";
import { useInboxThreadScrollStore } from "../../stores/inbox-thread-scroll-store";
import type { MessageRenderItem } from "./media-grouping";
import {
	getThreadItemKey,
	THREAD_FIRST_ITEM_INDEX_BASE,
} from "./scroll-helpers";

const recorder = vi.hoisted(() => ({
	props: [] as Record<string, unknown>[],
	scrollToIndex: [] as unknown[],
}));

vi.mock("react-virtuoso", async (importOriginal) => {
	const actual = await importOriginal<typeof import("react-virtuoso")>();
	const React = await import("react");
	type Props = ComponentProps<typeof actual.Virtuoso>;
	const Recorded = React.forwardRef(
		(props: Props, ref: Ref<VirtuosoHandle>) => {
			recorder.props.push(props as unknown as Record<string, unknown>);
			const inner = React.useRef<VirtuosoHandle | null>(null);
			React.useImperativeHandle(ref, () => {
				const handle = inner.current as VirtuosoHandle;
				return {
					...handle,
					scrollToIndex: (location) => {
						// Copy: Virtuoso fills in defaults (offset: 0) on the object.
						recorder.scrollToIndex.push(
							typeof location === "number" ? location : { ...location },
						);
						handle.scrollToIndex(location);
					},
				};
			});
			return <actual.Virtuoso {...props} ref={inner} />;
		},
	);
	return { ...actual, Virtuoso: Recorded };
});

import { VirtuosoMockContext } from "react-virtuoso";
import { InboxThreadMessageList } from "./thread-message-list";

const ROW = 100;
const VIEWPORT = 500;

const thread = (prefix: string, count: number): MessageRenderItem[] => [
	{ kind: "date-separator", key: "2026-11-20", label: "Today" },
	...Array.from({ length: count }, (_, index) => ({
		kind: "message" as const,
		message: {
			id: `${prefix}-${index}`,
			direction: "inbound" as const,
			deliveryStatus: "delivered" as const,
			authorLabel: "Customer",
			body: `${prefix} ${index}`,
			createdAt: new Date(
				Date.parse("2026-11-20T09:00:00.000Z") + index * 60_000,
			).toISOString(),
		},
		isRunStart: true,
		isRunEnd: true,
	})),
];

const Pane = ({
	items,
	searchAnchorIndex = null,
}: {
	readonly items: readonly MessageRenderItem[];
	readonly searchAnchorIndex?: number | null;
}) => (
	<NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
		<VirtuosoMockContext.Provider
			value={{ viewportHeight: VIEWPORT, itemHeight: ROW }}
		>
			<div className="relative">
				<InboxThreadMessageList
					conversationId="conv-s"
					items={items}
					renderItem={(item) => <span>{getThreadItemKey(item)}</span>}
					searchAnchorIndex={searchAnchorIndex}
				/>
			</div>
		</VirtuosoMockContext.Provider>
	</NextIntlClientProvider>
);

let rowCount = 0;
const latestProps = () => recorder.props[recorder.props.length - 1] ?? {};
const scroller = () => screen.getByTestId("virtuoso-scroller");
const bottomTop = () => rowCount * ROW - VIEWPORT;
/** A scroll Virtuoso (or assistive technology) causes: no input event. */
const scrollWithoutInput = (top: number) => {
	const element = scroller();
	act(() => {
		element.scrollTop = top;
		fireEvent.scroll(element);
	});
};
const scrollButton = () => screen.queryByTestId("thread-scroll-to-bottom");
/** What the list tells Virtuoso about following a new row right now. */
const follow = () =>
	(latestProps().followOutput as (atBottom: boolean) => unknown)(true);

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
	vi.setSystemTime(new Date("2026-11-28T09:00:00.000Z"));
	recorder.props = [];
	recorder.scrollToIndex = [];
	useInboxThreadScrollStore.setState({ positions: {} });
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
	Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
		configurable: true,
		get(this: HTMLElement) {
			return this.dataset.testid === "virtuoso-scroller" ? rowCount * ROW : 0;
		},
	});
	Object.defineProperty(HTMLElement.prototype, "clientHeight", {
		configurable: true,
		get(this: HTMLElement) {
			return this.dataset.testid === "virtuoso-scroller" ? VIEWPORT : 0;
		},
	});
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	Reflect.deleteProperty(HTMLElement.prototype, "scrollHeight");
	Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
});

describe("F1: a search hit or restore after the one-row preview", () => {
	const full = thread("s", 120);
	const preview = [full[0], full[full.length - 1]];

	it("keeps a search hit that arrives with the full window after the settle window", () => {
		rowCount = preview.length;
		const { rerender } = render(<Pane items={preview} />);
		act(() => {
			vi.advanceTimersByTime(1_700);
		});

		rowCount = full.length;
		recorder.scrollToIndex = [];
		rerender(<Pane items={full} searchAnchorIndex={20} />);

		// The preview → full window is a reset, not a 119-row prepend: with
		// the shift, Virtuoso kept the preview row (the latest message) in
		// view and slid the hit off to the bottom.
		expect(latestProps().firstItemIndex).toBe(THREAD_FIRST_ITEM_INDEX_BASE);
		// The only programmatic scroll in that commit is the search hit.
		expect(recorder.scrollToIndex).toEqual([
			{ index: 20, align: "center", behavior: "auto" },
		]);
		// Virtuoso did not get a "follow the new rows" go-ahead for it.
		expect(follow()).toBe(false);

		// Virtuoso settling the jump lands near the bottom once, and the list
		// grows: neither may re-pin to the latest message.
		scrollWithoutInput(bottomTop() - 40);
		act(() => {
			(latestProps().totalListHeightChanged as (height: number) => void)(
				rowCount * ROW,
			);
		});
		expect(recorder.scrollToIndex).toEqual([
			{ index: 20, align: "center", behavior: "auto" },
		]);

		// Virtuoso puts the hit in the middle; once the jump window closes
		// the state is read from the scroller: scrolled up, button shown.
		scrollWithoutInput(20 * ROW - VIEWPORT / 2);
		act(() => {
			vi.advanceTimersByTime(1_300);
		});
		expect(scrollButton()).not.toBeNull();
		expect(recorder.scrollToIndex).toHaveLength(1);
	});

	it("restores the remembered row when the full window arrives after the settle window", () => {
		useInboxThreadScrollStore
			.getState()
			.rememberThreadScrollPosition("conv-s", {
				anchorKey: getThreadItemKey(full[40]),
				anchorOffset: -12,
				lastSeen: null,
			});
		rowCount = preview.length;
		const { rerender } = render(<Pane items={preview} />);
		act(() => {
			vi.advanceTimersByTime(3_000);
		});

		rowCount = full.length;
		recorder.scrollToIndex = [];
		rerender(<Pane items={full} />);

		expect(latestProps().firstItemIndex).toBe(THREAD_FIRST_ITEM_INDEX_BASE);
		expect(recorder.scrollToIndex).toEqual([
			{ index: 40, align: "start", offset: 12, behavior: "auto" },
		]);
		expect(follow()).toBe(false);
		scrollWithoutInput(bottomTop());
		act(() => {
			(latestProps().totalListHeightChanged as (height: number) => void)(
				rowCount * ROW,
			);
		});
		expect(recorder.scrollToIndex).toHaveLength(1);
		expect(scrollButton()).not.toBeNull();
	});

	it("still treats real history above a full list as a prepend", () => {
		const tail = [full[0], ...full.slice(60)];
		rowCount = tail.length;
		const { rerender } = render(<Pane items={tail} />);
		rowCount = full.length;
		rerender(<Pane items={full} />);
		expect(latestProps().firstItemIndex).toBe(
			THREAD_FIRST_ITEM_INDEX_BASE - 59,
		);
	});
});

describe("F2: scrolling inside the settle window without input events", () => {
	it("reconciles from the scroller when the window closes, so the next message does not jump", () => {
		const items = thread("a", 80);
		rowCount = items.length;
		const { rerender } = render(<Pane items={items} />);
		// Virtuoso lands on the latest message...
		scrollWithoutInput(bottomTop());
		// ...then assistive technology scrolls 2000px up at 500ms. No wheel,
		// touch, pointer, focus or key event reaches the list.
		act(() => {
			vi.advanceTimersByTime(500);
		});
		scrollWithoutInput(bottomTop() - 2_000);
		expect(scrollButton()).toBeNull();

		act(() => {
			vi.advanceTimersByTime(1_100);
		});
		expect(scrollButton()).not.toBeNull();

		recorder.scrollToIndex = [];
		rowCount = items.length + 1;
		rerender(<Pane items={[...items, ...thread("a", 81).slice(81)]} />);
		expect(follow()).toBe(false);
		expect(recorder.scrollToIndex).toEqual([]);
	});

	it("ends the window on focus moving into the list", () => {
		const items = thread("a", 80);
		rowCount = items.length;
		render(<Pane items={items} />);
		scrollWithoutInput(bottomTop());
		fireEvent.focusIn(scroller());
		scrollWithoutInput(bottomTop() - 2_000);
		expect(scrollButton()).not.toBeNull();
	});

	it("ends the window on a scroll key on the page while the pointer is over the thread", () => {
		const items = thread("a", 80);
		rowCount = items.length;
		render(<Pane items={items} />);
		scrollWithoutInput(bottomTop());
		act(() => {
			vi.advanceTimersByTime(200);
		});
		fireEvent.pointerEnter(scroller());
		fireEvent.keyDown(document.body, { key: "PageUp" });
		scrollWithoutInput(bottomTop() - 2_000);
		expect(scrollButton()).not.toBeNull();
	});

	it("ends the window on a scroll key from inside the thread", () => {
		const items = thread("a", 80);
		rowCount = items.length;
		render(<Pane items={items} />);
		scrollWithoutInput(bottomTop());
		fireEvent.keyDown(scroller(), { key: "ArrowUp" });
		scrollWithoutInput(bottomTop() - 2_000);
		expect(scrollButton()).not.toBeNull();
	});

	it("R2: an unrelated ↓ on the page keeps a restore being placed", () => {
		// Holding ↓ at the end of the conversation list: the key repeats on
		// <body> while the chat opens, with the pointer outside the thread.
		const full = thread("a", 80);
		useInboxThreadScrollStore
			.getState()
			.rememberThreadScrollPosition("conv-s", {
				anchorKey: getThreadItemKey(full[30]),
				anchorOffset: 0,
				lastSeen: null,
			});
		rowCount = full.length;
		render(<Pane items={full} />);
		act(() => {
			vi.advanceTimersByTime(40);
		});
		fireEvent.keyDown(document.body, { key: "ArrowDown" });
		act(() => {
			vi.advanceTimersByTime(400);
		});
		fireEvent.keyDown(document.body, { key: "ArrowDown" });
		// Virtuoso's half-measured first pass lands near the bottom: ignored.
		scrollWithoutInput(bottomTop() - 30);
		expect(scrollButton()).not.toBeNull();
		// With the pointer over the thread, a page key right after opening is
		// still ignored (the tail of the previous action).
		cleanup();
		recorder.props = [];
		render(<Pane items={full} />);
		fireEvent.pointerEnter(scroller());
		fireEvent.keyDown(document.body, { key: "ArrowDown" });
		scrollWithoutInput(bottomTop() - 30);
		expect(scrollButton()).not.toBeNull();
	});

	it("keeps the window when typing in a text field", () => {
		const items = thread("a", 80);
		rowCount = items.length;
		render(<Pane items={items} />);
		scrollWithoutInput(bottomTop());
		const input = document.createElement("textarea");
		document.body.append(input);
		fireEvent.keyDown(input, { key: " " });
		scrollWithoutInput(bottomTop() - 40);
		scrollWithoutInput(bottomTop() - 2_000);
		expect(scrollButton()).toBeNull();
		input.remove();
	});
});

describe("R1 and the window-close pin", () => {
	it("R1: a click that does not focus the button (Safari) ends the jump window, so the next message is followed", () => {
		const items = thread("j", 120);
		rowCount = items.length;
		const { rerender } = render(<Pane items={items} />);
		scrollWithoutInput(bottomTop());
		act(() => {
			vi.advanceTimersByTime(1_800);
		});
		rerender(<Pane items={items} searchAnchorIndex={20} />);
		scrollWithoutInput(20 * ROW - VIEWPORT / 2);
		const button = scrollButton() as HTMLElement;
		expect(button).not.toBeNull();

		// fireEvent.click does not move focus, like a click or tap in Safari.
		fireEvent.click(button);
		expect(document.activeElement).not.toBe(button);
		expect(scrollButton()).toBeNull();
		scrollWithoutInput(bottomTop());

		rowCount = items.length + 1;
		rerender(<Pane items={thread("j", 121)} />);
		expect(follow()).toBe("smooth");

		// The old jump window's close must not bring the button back.
		act(() => {
			vi.advanceTimersByTime(1_500);
		});
		expect(scrollButton()).toBeNull();
	});

	it("does not reconcile while a requested trip to the bottom is running", () => {
		const items = thread("j", 120);
		rowCount = items.length;
		const { rerender } = render(<Pane items={items} />);
		scrollWithoutInput(bottomTop());
		act(() => {
			vi.advanceTimersByTime(1_800);
		});
		rerender(<Pane items={items} searchAnchorIndex={20} />);
		scrollWithoutInput(20 * ROW - VIEWPORT / 2);
		fireEvent.click(scrollButton() as HTMLElement);
		// Mid-way through the smooth scroll, far from the bottom.
		scrollWithoutInput(60 * ROW);
		act(() => {
			vi.advanceTimersByTime(1_300);
		});
		expect(scrollButton()).toBeNull();
	});

	it("pins to the true bottom when the window closes near it", () => {
		// A search hit on the latest row; a message arrives during the window
		// and sits 76px below the fold.
		const items = thread("j", 120);
		rowCount = items.length;
		const { rerender } = render(<Pane items={items} />);
		scrollWithoutInput(bottomTop());
		act(() => {
			vi.advanceTimersByTime(1_800);
		});
		rerender(<Pane items={items} searchAnchorIndex={items.length - 1} />);
		rowCount = items.length + 1;
		rerender(<Pane items={thread("j", 121)} />);
		recorder.scrollToIndex = [];
		scrollWithoutInput(bottomTop() - 76);
		act(() => {
			vi.advanceTimersByTime(1_300);
		});
		expect(scrollButton()).toBeNull();
		expect(recorder.scrollToIndex).toEqual([
			{ index: "LAST", align: "end", behavior: "auto" },
		]);
	});
});
