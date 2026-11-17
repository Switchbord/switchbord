import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@repo/design-system/components/ui/popover";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useInboxShortcuts } from "./inbox-keyboard-shortcuts";

// BORD-1129: Radix overlays (popovers, dialogs, the ⌘K palette) dismiss on
// Escape from a `document` capture listener that calls preventDefault() but
// not stopPropagation(), so the same keydown still bubbles to the inbox
// shortcuts' `window` listener. One Escape must close only the topmost layer.

const noop = () => undefined;

function InboxShortcutsHarness({
	children,
	onEscape,
}: {
	children: ReactNode;
	onEscape: () => void;
}) {
	useInboxShortcuts({
		onNavigateDown: noop,
		onNavigateUp: noop,
		onOpen: noop,
		onEscape,
		onArchive: noop,
		onReply: noop,
		onStar: noop,
		onFocusSearch: noop,
		onShowHelp: noop,
	});
	return <>{children}</>;
}

afterEach(() => {
	cleanup();
});

describe("useInboxShortcuts with Radix overlays (BORD-1129)", () => {
	it("closes an open popover on the first Escape without closing the conversation", async () => {
		const user = userEvent.setup();
		const onEscape = vi.fn();
		render(
			<InboxShortcutsHarness onEscape={onEscape}>
				<Popover>
					<PopoverTrigger>Labels</PopoverTrigger>
					<PopoverContent aria-label="Label picker">
						<button type="button">Urgent</button>
					</PopoverContent>
				</Popover>
			</InboxShortcutsHarness>,
		);

		await user.click(screen.getByRole("button", { name: "Labels" }));
		const popover = await screen.findByRole("dialog", {
			name: "Label picker",
		});
		expect(popover.contains(document.activeElement)).toBe(true);

		await user.keyboard("{Escape}");
		await waitFor(() =>
			expect(screen.queryByRole("dialog", { name: "Label picker" })).toBeNull(),
		);
		expect(onEscape).not.toHaveBeenCalled();

		// With no overlay left, the next Escape is the inbox's again.
		await user.keyboard("{Escape}");
		expect(onEscape).toHaveBeenCalledTimes(1);
	});

	it("closes an open dialog (⌘K-style, typing in its input) on the first Escape without closing the conversation", async () => {
		const user = userEvent.setup();
		const onEscape = vi.fn();
		render(
			<InboxShortcutsHarness onEscape={onEscape}>
				<Dialog defaultOpen>
					<DialogContent>
						<DialogTitle>Command palette</DialogTitle>
						<DialogDescription>Jump to anything</DialogDescription>
						<input aria-label="Search commands" />
					</DialogContent>
				</Dialog>
			</InboxShortcutsHarness>,
		);

		const input = await screen.findByRole("textbox", {
			name: "Search commands",
		});
		await user.type(input, "arch");
		expect(document.activeElement).toBe(input);

		await user.keyboard("{Escape}");
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(onEscape).not.toHaveBeenCalled();

		await user.keyboard("{Escape}");
		expect(onEscape).toHaveBeenCalledTimes(1);
	});
});
