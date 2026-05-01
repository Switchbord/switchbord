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

interface SavedReply {
	id: string;
	name: string;
	body: string;
	shortcut: string | null;
}

interface ReplyPickerProps {
	workspaceId: string;
	onSelect: (body: string) => void;
}

export const ReplyPicker = ({ workspaceId, onSelect }: ReplyPickerProps) => {
	const t = useTranslations("inbox.replyPicker");
	const [open, setOpen] = useState(false);
	const [replies, setReplies] = useState<readonly SavedReply[]>([]);
	const [query, setQuery] = useState("");
	const [highlightIndex, setHighlightIndex] = useState(0);
	const searchRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);

	// Fetch saved replies
	useEffect(() => {
		if (!workspaceId) return;
		const fetchReplies = async () => {
			try {
				const url = query.trim()
					? `/api/saved-replies?q=${encodeURIComponent(query.trim())}`
					: "/api/saved-replies";
				const res = await fetch(url);
				if (!res.ok) return;
				const data = (await res.json()) as { replies?: SavedReply[] };
				setReplies(data.replies ?? []);
				setHighlightIndex(0);
			} catch {
				// Silently ignore — picker is non-critical
			}
		};
		void fetchReplies();
	}, [workspaceId, query]);

	// Focus search input when popover opens
	useEffect(() => {
		if (open) {
			// Small delay for popover animation
			const timer = setTimeout(() => searchRef.current?.focus(), 50);
			return () => clearTimeout(timer);
		}
	}, [open]);

	const filteredReplies = useMemo(() => replies, [replies]);

	const handleSelect = useCallback(
		(reply: SavedReply) => {
			onSelect(reply.body);
			setOpen(false);
			setQuery("");
		},
		[onSelect],
	);

	const handleKeyDown = useCallback(
		(e: React.KeyboardEvent) => {
			if (e.key === "ArrowDown") {
				e.preventDefault();
				setHighlightIndex((prev) =>
					Math.min(prev + 1, filteredReplies.length - 1),
				);
			} else if (e.key === "ArrowUp") {
				e.preventDefault();
				setHighlightIndex((prev) => Math.max(prev - 1, 0));
			} else if (e.key === "Enter" && filteredReplies.length > 0) {
				e.preventDefault();
				handleSelect(filteredReplies[highlightIndex]);
			} else if (e.key === "Escape") {
				e.preventDefault();
				setOpen(false);
				setQuery("");
			}
		},
		[filteredReplies, highlightIndex, handleSelect],
	);

	// Scroll highlighted item into view
	useEffect(() => {
		if (listRef.current) {
			const highlighted = listRef.current.querySelector(
				'[data-highlighted="true"]',
			);
			highlighted?.scrollIntoView({ block: "nearest" });
		}
	}, [highlightIndex]);

	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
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
			<PopoverContent className="w-80 p-0" align="start" side="top">
				<div className="space-y-0">
					<div className="flex items-center gap-2 border-b px-3 py-2">
						<SearchIcon className="size-4 text-muted-foreground shrink-0" />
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
					<ScrollArea className="max-h-[280px]">
						<div ref={listRef}>
							{filteredReplies.length === 0 ? (
								<div className="px-3 py-6 text-center text-sm text-muted-foreground">
									{query ? t("noMatching") : t("empty")}
								</div>
							) : (
								filteredReplies.map((reply, index) => (
									<button
										key={reply.id}
										type="button"
										data-highlighted={index === highlightIndex}
										className={`w-full text-left px-3 py-2.5 transition-colors ${
											index === highlightIndex
												? "bg-accent text-accent-foreground"
												: "hover:bg-accent/50"
										}`}
										onClick={() => handleSelect(reply)}
										onMouseEnter={() => setHighlightIndex(index)}
									>
										<div className="flex items-center gap-2">
											<span className="text-sm font-medium truncate">
												{reply.name}
											</span>
											{reply.shortcut && (
												<code className="rounded bg-muted px-1 py-0.5 text-[10px] font-mono text-muted-foreground">
													{reply.shortcut}
												</code>
											)}
										</div>
										<p className="text-xs text-muted-foreground line-clamp-1 mt-0.5">
											{reply.body}
										</p>
									</button>
								))
							)}
						</div>
					</ScrollArea>
				</div>
			</PopoverContent>
		</Popover>
	);
};
