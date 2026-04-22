"use client";

/**
 * BORD-328: Slash commands for Margaret's composer.
 *
 * When the user types "/" as the FIRST character in the composer, a popover
 * appears with a filterable list of fast-lane commands. Selecting a command
 * either inserts a prompt stub into the composer or fires a side effect
 * (e.g. /clear starts a new chat).
 *
 * Pure client-side — no server changes. Keyboard navigable:
 *   ArrowUp / ArrowDown — move selection
 *   Enter / Tab         — pick the highlighted command
 *   Escape              — close the popover
 */

import { useCallback, useEffect, useMemo, useRef } from "react";

/** Kind of side-effect when a command is picked. */
type SlashCommandAction =
	/** Replace the composer input with a prompt stub. */
	| { kind: "insert"; text: string; placeCursorAtEnd?: boolean }
	/** Clear the current thread (invoke the "new chat" button). */
	| { kind: "new-chat" };

export interface SlashCommand {
	/** The literal slash trigger, e.g. "/new-template". */
	id: string;
	/** Short label rendered prominently. */
	label: string;
	/** One-line hint shown beside the label. */
	description: string;
	/** What happens when the user picks this command. */
	action: SlashCommandAction;
}

/**
 * Registered slash commands. Ordering matters — the first matches win.
 *
 * Keep this list small and high-signal; slash commands are a shortcut
 * for power users, not a full menu system.
 */
export const SLASH_COMMANDS: SlashCommand[] = [
	{
		id: "/new-template",
		label: "/new-template",
		description: "Start drafting a new WhatsApp template",
		action: {
			kind: "insert",
			text: "Create a new template called ",
			placeCursorAtEnd: true,
		},
	},
	{
		id: "/find-contact",
		label: "/find-contact",
		description: "Look up a contact by name, phone, or email",
		action: {
			kind: "insert",
			text: "Find contact ",
			placeCursorAtEnd: true,
		},
	},
	{
		id: "/draft-journey",
		label: "/draft-journey",
		description: "Scaffold a multi-step journey from a description",
		action: {
			kind: "insert",
			text: "Draft a journey for ",
			placeCursorAtEnd: true,
		},
	},
	{
		id: "/help",
		label: "/help",
		description: "Show what Margaret can do",
		action: {
			kind: "insert",
			text: "What can you help me with?",
			placeCursorAtEnd: true,
		},
	},
	{
		id: "/clear",
		label: "/clear",
		description: "Start a new chat (clears the current thread)",
		action: { kind: "new-chat" },
	},
];

/**
 * Return true iff the current composer input should trigger the
 * slash-command popover. Rule: input starts with "/" and contains no
 * whitespace (once the user types a space, they're writing a regular
 * prompt that just happens to begin with "/").
 */
export function shouldShowSlashCommands(input: string): boolean {
	if (!input.startsWith("/")) return false;
	return !/\s/.test(input);
}

/** Filter the command list by the current composer query. */
export function filterSlashCommands(input: string): SlashCommand[] {
	if (!shouldShowSlashCommands(input)) return [];
	const q = input.toLowerCase();
	return SLASH_COMMANDS.filter(
		(c) =>
			c.id.toLowerCase().startsWith(q) ||
			c.label.toLowerCase().includes(q.slice(1)),
	);
}

interface SlashCommandsProps {
	/** Current composer value. Used to decide visibility + filtering. */
	input: string;
	/** Highlighted index (0-based) managed by the parent composer. */
	activeIndex: number;
	/** Parent updates this when the user hovers or arrow-keys. */
	onActiveIndexChange: (i: number) => void;
	/** Fires when the user clicks / presses Enter on a command. */
	onPick: (cmd: SlashCommand) => void;
}

/**
 * Popover list anchored above the composer. The parent is responsible
 * for owning state (active index, open/closed) and for wiring keyboard
 * events — this component only renders and reports picks.
 */
export function SlashCommandsPopover({
	input,
	activeIndex,
	onActiveIndexChange,
	onPick,
}: SlashCommandsProps) {
	const filtered = useMemo(() => filterSlashCommands(input), [input]);
	const listRef = useRef<HTMLUListElement>(null);

	// Keep the highlighted row scrolled into view as the user arrow-keys.
	useEffect(() => {
		if (!listRef.current) return;
		const el = listRef.current.querySelector<HTMLElement>(
			`[data-index="${activeIndex}"]`,
		);
		if (el) {
			el.scrollIntoView({ block: "nearest" });
		}
	}, [activeIndex]);

	if (filtered.length === 0) return null;

	return (
		<div
			className="absolute left-0 right-0 bottom-full mb-2 z-20 rounded-md border border-border bg-popover text-popover-foreground shadow-md overflow-hidden"
			role="listbox"
			aria-label="Slash commands"
		>
			<ul ref={listRef} className="max-h-60 overflow-y-auto py-1">
				{filtered.map((cmd, i) => {
					const active = i === activeIndex;
					return (
						<li key={cmd.id} data-index={i}>
							<button
								type="button"
								role="option"
								aria-selected={active}
								onClick={() => onPick(cmd)}
								onMouseEnter={() => onActiveIndexChange(i)}
								className={
									"flex w-full items-center justify-between gap-3 px-3 py-1.5 text-left text-xs transition-colors " +
									(active ? "bg-muted text-foreground" : "hover:bg-muted/60")
								}
							>
								<span className="font-mono font-medium">{cmd.label}</span>
								<span className="truncate text-[11px] text-muted-foreground">
									{cmd.description}
								</span>
							</button>
						</li>
					);
				})}
			</ul>
			<div className="border-t border-border/60 px-3 py-1 text-[10px] text-muted-foreground bg-muted/40">
				↑↓ navigate · Enter to pick · Esc to close
			</div>
		</div>
	);
}

/**
 * Hook returning a keydown handler that drives the slash-commands popover
 * from the composer's existing `<textarea>`. The composer still owns the
 * `input` state; this hook just intercepts arrow / enter / escape when the
 * popover is open.
 *
 * Parent composer is expected to wire the returned handler *before* its
 * own (normal Enter-to-send) handler.
 */
export function useSlashCommandsKeyboard(args: {
	input: string;
	activeIndex: number;
	setActiveIndex: (i: number | ((prev: number) => number)) => void;
	onPick: (cmd: SlashCommand) => void;
	onDismiss: () => void;
}) {
	const { input, activeIndex, setActiveIndex, onPick, onDismiss } = args;

	const filtered = useMemo(() => filterSlashCommands(input), [input]);
	const open = filtered.length > 0;

	// Reset highlight if the filter shrinks below the current active row.
	useEffect(() => {
		if (activeIndex >= filtered.length && filtered.length > 0) {
			setActiveIndex(0);
		}
	}, [filtered.length, activeIndex, setActiveIndex]);

	const onKeyDown = useCallback(
		(e: React.KeyboardEvent): boolean => {
			if (!open) return false;
			if (e.key === "ArrowDown") {
				e.preventDefault();
				setActiveIndex((prev) => (prev + 1) % filtered.length);
				return true;
			}
			if (e.key === "ArrowUp") {
				e.preventDefault();
				setActiveIndex(
					(prev) => (prev - 1 + filtered.length) % filtered.length,
				);
				return true;
			}
			if (e.key === "Enter" || e.key === "Tab") {
				e.preventDefault();
				const cmd = filtered[activeIndex] ?? filtered[0];
				if (cmd) onPick(cmd);
				return true;
			}
			if (e.key === "Escape") {
				e.preventDefault();
				onDismiss();
				return true;
			}
			return false;
		},
		[open, filtered, activeIndex, setActiveIndex, onPick, onDismiss],
	);

	return { open, filtered, onKeyDown };
}
