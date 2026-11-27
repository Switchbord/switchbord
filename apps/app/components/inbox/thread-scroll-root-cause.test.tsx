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
import { Virtuoso, VirtuosoMockContext } from "react-virtuoso";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
