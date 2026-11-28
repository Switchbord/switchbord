/**
 * Review findings F1 and F2 on the real react-virtuoso.
 *
 * The real <Virtuoso> renders here, wrapped by a recorder that keeps the
 * props it receives, the `followOutput` decisions it gets back, and the
 * `scrollToIndex` calls made through its handle. jsdom has no layout, so the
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
	followOutput: [] as unknown[],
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
			const followOutput = props.followOutput;
			const recordedFollowOutput =
				typeof followOutput === "function"
					? (atBottom: boolean) => {
							const decision = followOutput(atBottom);
							recorder.followOutput.push(decision);
							return decision;
						}
					: followOutput;
			return (
				<actual.Virtuoso
					{...props}
					ref={inner}
					followOutput={recordedFollowOutput}
				/>
			);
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

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
	vi.setSystemTime(new Date("2026-11-28T09:00:00.000Z"));
	recorder.props = [];
	recorder.scrollToIndex = [];
	recorder.followOutput = [];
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
		recorder.followOutput = [];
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
		expect(recorder.followOutput).not.toContain("smooth");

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
		recorder.followOutput = [];
		rerender(<Pane items={full} />);

		expect(latestProps().firstItemIndex).toBe(THREAD_FIRST_ITEM_INDEX_BASE);
		expect(recorder.scrollToIndex).toEqual([
			{ index: 40, align: "start", offset: 12, behavior: "auto" },
		]);
		expect(recorder.followOutput).not.toContain("smooth");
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
		recorder.followOutput = [];
		rowCount = items.length + 1;
		rerender(<Pane items={[...items, ...thread("a", 81).slice(81)]} />);
		expect(recorder.followOutput).not.toContain("smooth");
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

	it("ends the window on a scroll key pressed anywhere outside a text field", () => {
		const items = thread("a", 80);
		rowCount = items.length;
		render(<Pane items={items} />);
		scrollWithoutInput(bottomTop());
		fireEvent.keyDown(document.body, { key: "PageUp" });
		scrollWithoutInput(bottomTop() - 2_000);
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
