"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@repo/design-system/components/ui/popover";
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
import { MessageSquareQuoteIcon, SearchIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	DEFAULT_TRAVEL_SLASH_SHORTCUTS,
	filterSlashShortcuts,
	mergeDefaultSlashShortcuts,
	normalizeShortcutToken,
	renderSlashShortcutBody,
	type SlashShortcut,
	type SlashShortcutContext,
} from "./slash-shortcuts";

interface SavedReply {
	id: string;
	name: string;
	body: string;
	shortcut: string | null;
}

export type SavedReplyContext = SlashShortcutContext;

interface ReplyPickerProps {
	workspaceId: string;
	onShortcutsChange?: (shortcuts: readonly SlashShortcut[]) => void;
	onSelect: (body: string) => void;
	context?: SavedReplyContext;
}

const toSlashShortcut = (reply: SavedReply): SlashShortcut => ({
	id: reply.id,
	name: reply.name,
	body: reply.body,
	shortcut: reply.shortcut,
	source: "workspace",
});

export const ReplyPicker = ({
	workspaceId,
	onShortcutsChange,
	onSelect,
	context,
}: ReplyPickerProps) => {
	const t = useTranslations("inbox.replyPicker");
	const [buttonOpen, setButtonOpen] = useState(false);
	const [shortcuts, setShortcuts] = useState<readonly SlashShortcut[]>(
		DEFAULT_TRAVEL_SLASH_SHORTCUTS,
	);
	const [query, setQuery] = useState("");
	const [highlightIndex, setHighlightIndex] = useState(0);
	const searchRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (!workspaceId) return;
		const fetchReplies = async () => {
			try {
				const res = await fetch("/api/saved-replies");
				if (!res.ok) return;
				const data = (await res.json()) as { replies?: SavedReply[] };
				const mergedShortcuts = mergeDefaultSlashShortcuts(
					(data.replies ?? []).map(toSlashShortcut),
				);
				setShortcuts(mergedShortcuts);
				onShortcutsChange?.(mergedShortcuts);
				setHighlightIndex(0);
			} catch {
				// Silently ignore — picker is non-critical.
			}
		};
		void fetchReplies();
	}, [onShortcutsChange, workspaceId]);

	useEffect(() => {
		if (buttonOpen) {
			const timer = setTimeout(() => searchRef.current?.focus(), 50);
			return () => clearTimeout(timer);
		}
	}, [buttonOpen]);

	const filteredShortcuts = useMemo(
		() => filterSlashShortcuts(shortcuts, normalizeShortcutToken(query)),
		[query, shortcuts],
	);

	const handleSelect = useCallback(
		(shortcut: SlashShortcut) => {
			onSelect(renderSlashShortcutBody(shortcut.body, context));
			setButtonOpen(false);
			setQuery("");
		},
		[context, onSelect],
	);

	const handleKeyDown = useCallback(
		(e: React.KeyboardEvent) => {
			if (filteredShortcuts.length === 0 && e.key !== "Escape") return;
			if (e.key === "ArrowDown") {
				e.preventDefault();
				setHighlightIndex((prev) =>
					Math.min(prev + 1, filteredShortcuts.length - 1),
				);
			} else if (e.key === "ArrowUp") {
				e.preventDefault();
				setHighlightIndex((prev) => Math.max(prev - 1, 0));
			} else if (e.key === "Enter" || e.key === "Tab") {
				e.preventDefault();
				handleSelect(filteredShortcuts[highlightIndex] ?? filteredShortcuts[0]);
			} else if (e.key === "Escape") {
				e.preventDefault();
				setButtonOpen(false);
				setQuery("");
			}
		},
		[filteredShortcuts, highlightIndex, handleSelect],
	);

	useEffect(() => {
		setHighlightIndex((current) =>
			filteredShortcuts.length === 0
				? 0
				: Math.min(current, filteredShortcuts.length - 1),
		);
	}, [filteredShortcuts.length]);

	useEffect(() => {
		if (listRef.current) {
			const highlighted = listRef.current.querySelector(
				'[data-highlighted="true"]',
			);
			highlighted?.scrollIntoView({ block: "nearest" });
		}
	}, [highlightIndex]);

	const menu = (
		<div
			className="w-96 max-w-[min(28rem,calc(100vw-2rem))] overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-md"
			role="listbox"
		>
			<ScrollArea className="max-h-72">
				<div ref={listRef}>
					{filteredShortcuts.length === 0 ? (
						<div className="px-3 py-6 text-center text-sm text-muted-foreground">
							No shortcuts found
						</div>
					) : (
						filteredShortcuts.map((shortcut, index) => (
							<button
								key={shortcut.id}
								type="button"
								role="option"
								aria-selected={index === highlightIndex}
								data-highlighted={index === highlightIndex}
								className={`w-full px-3 py-2.5 text-left transition-colors ${
									index === highlightIndex ? "bg-accent" : "hover:bg-accent/50"
								}`}
								onClick={() => handleSelect(shortcut)}
								onMouseEnter={() => setHighlightIndex(index)}
							>
								<div className="flex items-baseline gap-3">
									<span className="font-mono text-sm font-semibold text-foreground">
										/
										{normalizeShortcutToken(shortcut.shortcut ?? shortcut.name)}
									</span>
									<span className="line-clamp-1 text-xs text-muted-foreground">
										{renderSlashShortcutBody(shortcut.body, context)}
									</span>
								</div>
							</button>
						))
					)}
				</div>
			</ScrollArea>
			<div className="border-t border-border/60 bg-muted/40 px-3 py-1 text-[10px] text-muted-foreground">
				↑↓ navigate · Enter/Tab inserts · Esc closes · does not send
			</div>
		</div>
	);

	return (
		<Popover
			open={buttonOpen}
			onOpenChange={(next) => {
				setButtonOpen(next);
				if (!next) setQuery("");
			}}
		>
			<PopoverTrigger asChild>
				<Button
					variant="ghost"
					size="icon"
					className="size-8 shrink-0"
					title={t("insertTitle")}
				>
					<MessageSquareQuoteIcon className="size-4" />
					<span className="sr-only">{t("savedReplies")}</span>
				</Button>
			</PopoverTrigger>
			<PopoverContent className="w-auto p-0" align="start" side="top">
				<div className="space-y-0">
					<div className="flex items-center gap-2 border-b px-3 py-2">
						<SearchIcon className="size-4 shrink-0 text-muted-foreground" />
						<input
							ref={searchRef}
							type="text"
							placeholder={t("searchPlaceholder")}
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							onKeyDown={handleKeyDown}
							className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
						/>
					</div>
					{menu}
				</div>
			</PopoverContent>
		</Popover>
	);
};
