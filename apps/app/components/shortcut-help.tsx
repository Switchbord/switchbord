"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from "@repo/design-system/components/ui/dialog";
import { Kbd, KbdGroup } from "@repo/design-system/components/ui/kbd";
import type { ShortcutDefinition } from "@/lib/inbox-keyboard-shortcuts";
import { INBOX_SHORTCUTS } from "@/lib/inbox-keyboard-shortcuts";

// ── Helpers ───────────────────────────────────────────────────────────────

type Category = ShortcutDefinition["category"];

const CATEGORY_LABELS: Record<Category, string> = {
	navigation: "Navigation",
	action: "Actions",
	search: "Search",
	general: "General",
};

const CATEGORY_ORDER: readonly Category[] = [
	"navigation",
	"action",
	"search",
	"general",
];

// ── Component ─────────────────────────────────────────────────────────────

interface ShortcutHelpProps {
	/** Whether the dialog is open */
	open: boolean;
	/** Callback when the dialog should close */
	onOpenChange: (open: boolean) => void;
	/**
	 * Current composer send mode. When provided (together with
	 * `onSendModeToggle`) the dialog renders a "Composer" section at the top
	 * with the send/new-line key rows and a toggle button — this replaced the
	 * old SendModeHint caption inside the composer bubble.
	 */
	sendMode?: "enter" | "ctrl-enter";
	/** Toggles between Enter-to-send and Ctrl+Enter-to-send. */
	onSendModeToggle?: () => void;
}

/**
 * Dialog overlay showing all available inbox keyboard shortcuts,
 * grouped by category (Navigation, Actions, Search, General).
 *
 * Triggered by pressing `?` or clicking the keyboard icon in the toolbar.
 */
export function ShortcutHelp({
	open,
	onOpenChange,
	sendMode,
	onSendModeToggle,
}: ShortcutHelpProps) {
	// Group shortcuts by category in a stable order.
	// Deduplicate entries that share the same label across keys
	// (e.g. "Next conversation" appears for both `j` and `↓`).
	const grouped = CATEGORY_ORDER.map((category) => {
		const shortcuts = INBOX_SHORTCUTS.filter((s) => s.category === category);
		// Merge keys for shortcuts with the same label within a category.
		const merged = new Map<string, { label: string; keys: string[] }>();
		for (const s of shortcuts) {
			const existing = merged.get(s.label);
			if (existing) {
				existing.keys.push(s.key);
			} else {
				merged.set(s.label, { label: s.label, keys: [s.key] });
			}
		}
		return {
			category,
			label: CATEGORY_LABELS[category],
			shortcuts: Array.from(merged.values()),
		};
	}).filter((group) => group.shortcuts.length > 0);

	const showComposerSection = sendMode !== undefined && !!onSendModeToggle;
	const isEnterMode = sendMode === "enter";

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Keyboard Shortcuts</DialogTitle>
					<DialogDescription>
						Use these shortcuts to navigate and manage your inbox faster.
					</DialogDescription>
				</DialogHeader>
				<div className="space-y-5">
					{showComposerSection ? (
						<div>
							<div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
								Composer
							</div>
							<div className="space-y-1.5">
								<div className="flex items-center justify-between rounded-md px-2 py-1.5 text-sm">
									<span className="text-foreground">Send message</span>
									<KbdGroup>
										{isEnterMode ? (
											<Kbd>Enter</Kbd>
										) : (
											<>
												<Kbd>Ctrl</Kbd>
												<Kbd>Enter</Kbd>
											</>
										)}
									</KbdGroup>
								</div>
								<div className="flex items-center justify-between rounded-md px-2 py-1.5 text-sm">
									<span className="text-foreground">New line</span>
									<KbdGroup>
										<Kbd>Shift</Kbd>
										<Kbd>Enter</Kbd>
									</KbdGroup>
								</div>
								<div className="px-2 pt-1">
									<Button
										type="button"
										variant="outline"
										size="sm"
										onClick={onSendModeToggle}
									>
										{isEnterMode
											? "Switch to Ctrl+Enter to send"
											: "Switch to Enter to send"}
									</Button>
								</div>
							</div>
						</div>
					) : null}
					{grouped.map((group) => (
						<div key={group.category}>
							<div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
								{group.label}
							</div>
							<div className="space-y-1.5">
								{group.shortcuts.map((shortcut) => (
									<div
										key={shortcut.label}
										className="flex items-center justify-between rounded-md px-2 py-1.5 text-sm"
									>
										<span className="text-foreground">{shortcut.label}</span>
										<KbdGroup>
											{shortcut.keys.map((k, i) => (
												// biome-ignore lint/suspicious/noArrayIndexKey: index key is acceptable here
												<Kbd key={`${k}-${i}`}>{k}</Kbd>
											))}
										</KbdGroup>
									</div>
								))}
							</div>
						</div>
					))}
				</div>
			</DialogContent>
		</Dialog>
	);
}
