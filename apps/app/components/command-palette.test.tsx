import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CommandPalette } from "./command-palette";
import {
	CommandPaletteProvider,
	useCommandPalette,
} from "./command-palette-provider";

vi.mock("next/navigation", () => ({
	useRouter: () => ({
		push: vi.fn(),
	}),
}));

// jsdom doesn't provide ResizeObserver but cmdk/Radix Dialog relies on it.
class ResizeObserverStub {
	observe() {}
	unobserve() {}
	disconnect() {}
}
vi.stubGlobal("ResizeObserver", ResizeObserverStub);

// jsdom doesn't implement scrollIntoView; cmdk calls it when selecting items.
if (typeof Element !== "undefined" && !Element.prototype.scrollIntoView) {
	Element.prototype.scrollIntoView = function noop() {};
}

// Stub fetch so the palette's recent-conversations request doesn't blow up.
const fetchMock = vi.fn(
	async () =>
		new Response(JSON.stringify({ conversations: [] }), {
			headers: { "content-type": "application/json" },
		}),
);
vi.stubGlobal("fetch", fetchMock);

function OpenTrigger() {
	const { open } = useCommandPalette();
	return (
		<button type="button" onClick={open}>
			open-palette
		</button>
	);
}

describe("CommandPalette", () => {
	it("opens via the programmatic trigger and focuses the search input", async () => {
		render(
			<CommandPaletteProvider>
				<OpenTrigger />
				<CommandPalette />
			</CommandPaletteProvider>,
		);

		// Dialog not rendered yet
		expect(
			screen.queryByPlaceholderText("Type a command or search…"),
		).toBeNull();

		fireEvent.click(screen.getByText("open-palette"));

		const input = await screen.findByPlaceholderText(
			"Type a command or search…",
		);
		expect(input).toBeDefined();
		// CommandInput is autoFocused on mount
		expect(document.activeElement).toBe(input);

		// Navigation group should always render
		expect(screen.getByText("Navigation")).toBeDefined();
		expect(screen.getByText("Inbox")).toBeDefined();
		expect(screen.getByText("Broadcasts")).toBeDefined();
	});

	it("opens via Cmd+K keyboard shortcut", async () => {
		render(
			<CommandPaletteProvider>
				<CommandPalette />
			</CommandPaletteProvider>,
		);

		// The shortcut listener is registered on `document` (command-palette.tsx).
		// A keydown dispatched on `window` never reaches it: `window` sits above
		// `document` in the event path, so the event does not bubble down to it.
		fireEvent.keyDown(document, { key: "k", metaKey: true });

		const input = await screen.findByPlaceholderText(
			"Type a command or search…",
		);
		expect(input).toBeDefined();
	});
});
