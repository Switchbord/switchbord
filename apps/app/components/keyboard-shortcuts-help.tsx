"use client";

import {
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogDescription,
} from "@repo/design-system/components/ui/dialog";
import { Kbd, KbdGroup } from "@repo/design-system/components/ui/kbd";
import { INBOX_SHORTCUTS } from "@/lib/inbox-keyboard-shortcuts";
import type { ShortcutDefinition } from "@/lib/inbox-keyboard-shortcuts";

// ── Helpers ───────────────────────────────────────────────────────────────

type Category = ShortcutDefinition["category"];

const CATEGORY_LABELS: Record<Category, string> = {
	navigation: "Navigation",
	action: "Actions",
	search: "Search",
	general: "General",
};

const CATEGORY_ORDER: readonly Category[] = ["navigation", "action", "search", "general"];

// ── Component ─────────────────────────────────────────────────────────────

interface KeyboardShortcutsHelpProps {
	/** Whether the dialog is open */
	open: boolean;
	/** Callback when the dialog should close */
	onOpenChange: (open: boolean) => void;
}

export function KeyboardShortcutsHelp({
	open,
	onOpenChange,
}: KeyboardShortcutsHelpProps) {
	// Group shortcuts by category in a stable order.
	const grouped = CATEGORY_ORDER.map((category) => ({
		category,
		label: CATEGORY_LABELS[category],
		shortcuts: INBOX_SHORTCUTS.filter((s) => s.category === category),
	})).filter((group) => group.shortcuts.length > 0);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>Keyboard Shortcuts</DialogTitle>
					<DialogDescription>
						Use these shortcuts to navigate and manage your inbox
						faster.
					</DialogDescription>
				</DialogHeader>
				<div className="space-y-5">
					{grouped.map((group) => (
						<div key={group.category}>
							<div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
								{group.label}
							</div>
							<div className="space-y-1.5">
								{group.shortcuts.map((shortcut) => (
									<div
										key={shortcut.key}
										className="flex items-center justify-between rounded-md px-2 py-1.5 text-sm"
									>
										<span className="text-foreground">
											{shortcut.label}
										</span>
										<KbdGroup>
											<Kbd>{shortcut.key}</Kbd>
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
