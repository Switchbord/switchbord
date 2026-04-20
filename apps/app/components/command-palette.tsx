"use client";

import {
	CommandDialog,
	CommandEmpty,
	CommandGroup,
	CommandInput,
	CommandItem,
	CommandList,
	CommandShortcut,
} from "@repo/design-system/components/ui/command";
import { Kbd, KbdGroup } from "@repo/design-system/components/ui/kbd";
import { useRouter } from "next/navigation";
import { useCallback, useEffect } from "react";
import { type CommandCategory, useCommandItems } from "@/lib/use-command-items";
import { useCommandPalette } from "./command-palette-provider";

// ---------------------------------------------------------------------------
// Category labels (display order)
// ---------------------------------------------------------------------------

const categories: { key: CommandCategory; label: string }[] = [
	{ key: "navigation", label: "Navigation" },
	{ key: "actions", label: "Actions" },
	{ key: "settings", label: "Settings" },
];

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export const CommandPalette = () => {
	const router = useRouter();
	const items = useCommandItems(router);
	const { isOpen, open, close } = useCommandPalette();

	// ── Global keyboard shortcut: ⌘K / Ctrl+K ────────────────────────────
	useEffect(() => {
		const handleKeyDown = (e: KeyboardEvent) => {
			if (e.key === "k" && (e.metaKey || e.ctrlKey)) {
				e.preventDefault();
				if (isOpen) {
					close();
				} else {
					open();
				}
			}
		};

		document.addEventListener("keydown", handleKeyDown);
		return () => document.removeEventListener("keydown", handleKeyDown);
	}, [isOpen, open, close]);

	// ── Run item & close palette ─────────────────────────────────────────
	const runItem = useCallback(
		(onSelect: () => void) => {
			close();
			onSelect();
		},
		[close],
	);

	return (
		<CommandDialog
			open={isOpen}
			onOpenChange={(nextOpen) => {
				if (!nextOpen) close();
			}}
		>
			<CommandInput placeholder="Type a command or search…" />
			<CommandList>
				<CommandEmpty>No results found.</CommandEmpty>
				{categories.map(({ key, label }) => {
					const groupItems = items.filter((item) => item.category === key);
					if (groupItems.length === 0) return null;

					return (
						<CommandGroup key={key} heading={label}>
							{groupItems.map((item) => {
								const Icon = item.icon;
								return (
									<CommandItem
										key={item.id}
										value={`${item.label} ${item.category}`}
										onSelect={() => runItem(item.onSelect)}
									>
										<Icon className="size-4" />
										<span>{item.label}</span>
										{item.shortcut && (
											<CommandShortcut>
												<KbdGroup>
													{item.shortcut.split("").map((ch, i) => (
														// biome-ignore lint/suspicious/noArrayIndexKey: index key is acceptable here
														<Kbd key={`${ch}-${i}`}>{ch}</Kbd>
													))}
												</KbdGroup>
											</CommandShortcut>
										)}
									</CommandItem>
								);
							})}
						</CommandGroup>
					);
				})}
			</CommandList>
		</CommandDialog>
	);
};
