/**
 * Pins the root cause of "switching chats sometimes resets to the first
 * message" (fixed in v0.18.204).
 *
 * The old thread pane stored `rangeChanged().startIndex` as each
 * conversation's scroll position and restored it with
 * `scrollToIndex({ align: "start" })`. That index is the first *rendered*
 * row, and the pane renders 800px of overscan above the viewport
 * (`increaseViewportBy.top`). For any thread shorter than viewport + 800px it
 * is always row 0, so returning to the chat jumped to the first message.
 *
 * The thread list now reads the first *visible* row from DOM geometry
 * (`getThreadViewportAnchor`) and never uses `rangeChanged`.
 */
import {
	act,
	cleanup,
	fireEvent,
	render,
	screen,
} from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { Virtuoso, VirtuosoMockContext } from "react-virtuoso";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import messages from "../../messages/en.json";
import type { MessageRenderItem } from "./media-grouping";
import { getThreadItemKey } from "./scroll-helpers";
import { InboxThreadMessageList } from "./thread-message-list";

const ROW_HEIGHT = 72;
const VIEWPORT_HEIGHT = 900;
const rows = Array.from({ length: 50 }, (_, index) => `row-${index}`);

beforeEach(() => {
	vi.stubGlobal(
		"ResizeObserver",
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	);
});

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
});

describe("react-virtuoso rangeChanged", () => {
	it("reports the first rendered row (overscan included), not the first visible one", () => {
		const ranges: { startIndex: number; endIndex: number }[] = [];
		render(
			<VirtuosoMockContext.Provider
				value={{ viewportHeight: VIEWPORT_HEIGHT, itemHeight: ROW_HEIGHT }}
			>
				<Virtuoso
					data={rows}
					increaseViewportBy={{ top: 800, bottom: 800 }}
					rangeChanged={(range) => ranges.push(range)}
					itemContent={(_index, row) => <div>{row}</div>}
				/>
			</VirtuosoMockContext.Provider>,
		);
		const scroller = screen.getByTestId("virtuoso-scroller");
		act(() => {
			scroller.scrollTop = 500;
			fireEvent.scroll(scroller);
		});

		const firstVisibleRow = Math.floor(500 / ROW_HEIGHT);
		expect(firstVisibleRow).toBe(6);
		expect(ranges.at(-1)?.startIndex).toBe(0);
	});
});

describe("InboxThreadMessageList with the real react-virtuoso", () => {
	const items: MessageRenderItem[] = [
		{ kind: "date-separator", key: "2026-11-20", label: "Today" },
		...Array.from({ length: 30 }, (_, index) => ({
			kind: "message" as const,
			message: {
				id: `m-${index}`,
				direction: "inbound" as const,
				deliveryStatus: "delivered" as const,
				authorLabel: "Customer",
				body: `Body ${index}`,
				createdAt: new Date(
					Date.parse("2026-11-20T09:00:00.000Z") + index * 60_000,
				).toISOString(),
			},
			isRunStart: true,
			isRunEnd: true,
		})),
	];

	// Desktop passes no edge spacer, mobile passes one. An explicit
	// `components={undefined}` makes Virtuoso throw on mount.
	it.each([
		["desktop", undefined],
		["mobile", "h-3"],
	])("mounts without errors (%s props)", (_label, edgeSpacerClassName) => {
		const errors = vi.spyOn(console, "error").mockImplementation(() => {});
		render(
			<NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
				<VirtuosoMockContext.Provider
					value={{ viewportHeight: VIEWPORT_HEIGHT, itemHeight: ROW_HEIGHT }}
				>
					<InboxThreadMessageList
						conversationId="conv-a"
						items={items}
						renderItem={(item) => <span>{getThreadItemKey(item)}</span>}
						edgeSpacerClassName={edgeSpacerClassName}
					/>
				</VirtuosoMockContext.Provider>
			</NextIntlClientProvider>,
		);
		const scroller = screen.getByTestId("virtuoso-scroller");
		act(() => {
			scroller.scrollTop = 500;
			fireEvent.scroll(scroller);
		});
		expect(scroller.isConnected).toBe(true);
		expect(errors).not.toHaveBeenCalled();
		errors.mockRestore();
	});
});
