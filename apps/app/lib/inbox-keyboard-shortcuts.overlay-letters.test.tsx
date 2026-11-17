import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@repo/design-system/components/ui/dropdown-menu";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@repo/design-system/components/ui/popover";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useInboxShortcuts } from "./inbox-keyboard-shortcuts";

// BORD-1129 (review NOTE-1): Radix menu/select typeahead consumes printable
// keys without preventDefault(), so plain-key inbox shortcuts (e = archive,
// s = star, j = next, Enter = open) must not fire while focus is inside an
// open overlay. Escape and modifier combos keep working.

const makeHandlers = () => ({
	onNavigateDown: vi.fn(),
	onNavigateUp: vi.fn(),
	onOpen: vi.fn(),
	onEscape: vi.fn(),
	onArchive: vi.fn(),
	onReply: vi.fn(),
	onStar: vi.fn(),
	onFocusSearch: vi.fn(),
	onShowHelp: vi.fn(),
	onNextTab: vi.fn(),
	onPreviousTab: vi.fn(),
	onDraftWithMe: vi.fn(),
});

type Handlers = ReturnType<typeof makeHandlers>;

function Harness({
	children,
	handlers,
}: {
	children: ReactNode;
	handlers: Handlers;
}) {
	useInboxShortcuts(handlers);
	return <>{children}</>;
}

afterEach(cleanup);

describe("useInboxShortcuts: plain keys inside open overlays (BORD-1129)", () => {
	it("does not archive/star/navigate when letters are typed in an open dropdown menu", async () => {
		const user = userEvent.setup();
		const handlers = makeHandlers();
		render(
			<Harness handlers={handlers}>
				<DropdownMenu>
					<DropdownMenuTrigger>Actions</DropdownMenuTrigger>
					<DropdownMenuContent>
						<DropdownMenuItem>Mark unread</DropdownMenuItem>
						<DropdownMenuItem>Snooze</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</Harness>,
		);

		await user.click(screen.getByRole("button", { name: "Actions" }));
		const menu = await screen.findByRole("menu");
		expect(menu.contains(document.activeElement)).toBe(true);

		await user.keyboard("e");
		await user.keyboard("s");
		await user.keyboard("j");
		await user.keyboard("?");

		expect(handlers.onArchive).not.toHaveBeenCalled();
		expect(handlers.onStar).not.toHaveBeenCalled();
		expect(handlers.onNavigateDown).not.toHaveBeenCalled();
		expect(handlers.onShowHelp).not.toHaveBeenCalled();

		// Modifier shortcuts still work from inside the menu.
		await user.keyboard("{Control>}e{/Control}");
		expect(handlers.onArchive).toHaveBeenCalledTimes(1);
	});

	it("lets Enter activate a button inside a popover instead of opening a conversation", async () => {
		const user = userEvent.setup();
		const handlers = makeHandlers();
		const onUrgent = vi.fn();
		render(
			<Harness handlers={handlers}>
				<Popover>
					<PopoverTrigger>Labels</PopoverTrigger>
					<PopoverContent aria-label="Label picker">
						<button type="button" onClick={onUrgent}>
							Urgent
						</button>
					</PopoverContent>
				</Popover>
			</Harness>,
		);

		await user.click(screen.getByRole("button", { name: "Labels" }));
		await screen.findByRole("dialog", { name: "Label picker" });
		screen.getByRole("button", { name: "Urgent" }).focus();

		await user.keyboard("e");
		await user.keyboard("{Enter}");

		expect(handlers.onArchive).not.toHaveBeenCalled();
		expect(handlers.onOpen).not.toHaveBeenCalled();
		expect(onUrgent).toHaveBeenCalledTimes(1);
	});

	it("does not fire plain-key shortcuts from inside a modal dialog", async () => {
		const user = userEvent.setup();
		const handlers = makeHandlers();
		render(
			<Harness handlers={handlers}>
				<Dialog defaultOpen>
					<DialogContent>
						<DialogTitle>Close review</DialogTitle>
						<DialogDescription>Confirm closing this review.</DialogDescription>
						<button type="button">Confirm</button>
					</DialogContent>
				</Dialog>
			</Harness>,
		);

		screen.getByRole("button", { name: "Confirm" }).focus();
		await user.keyboard("s");
		await user.keyboard("k");

		expect(handlers.onStar).not.toHaveBeenCalled();
		expect(handlers.onNavigateUp).not.toHaveBeenCalled();
	});

	it("still fires plain-key shortcuts outside any overlay", async () => {
		const user = userEvent.setup();
		const handlers = makeHandlers();
		render(
			<Harness handlers={handlers}>
				<button type="button">Conversation pane</button>
			</Harness>,
		);

		screen.getByRole("button", { name: "Conversation pane" }).focus();
		await user.keyboard("j");
		await user.keyboard("s");

		expect(handlers.onNavigateDown).toHaveBeenCalledTimes(1);
		expect(handlers.onStar).toHaveBeenCalledTimes(1);
	});
});
