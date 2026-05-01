"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Popover,
	PopoverContent,
	PopoverTrigger,
} from "@repo/design-system/components/ui/popover";
import { ScrollArea } from "@repo/design-system/components/ui/scroll-area";
import { cn } from "@repo/design-system/lib/utils";
import {
	BellIcon,
	ClockIcon,
	CoffeeIcon,
	FlagIcon,
	GamepadIcon,
	LeafIcon,
	LightbulbIcon,
	PlaneIcon,
	SearchIcon,
	SmileIcon,
	UserIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	EMOJI_CATEGORIES,
	type EmojiCategoryId,
	type EmojiEntry,
	RECENTS_LIMIT,
	searchEmojis,
} from "./emoji-data";

const RECENTS_STORAGE_KEY = "switchbord:emoji-picker:recents";

interface EmojiPickerProps {
	readonly onSelect: (emoji: string) => void;
	/** Optional className override on the trigger button. */
	readonly className?: string;
}

interface CategoryTab {
	readonly id: EmojiCategoryId | "recents";
	readonly Icon: React.ComponentType<{ className?: string }>;
	readonly translationKey: string;
}

const CATEGORY_TABS: readonly CategoryTab[] = [
	{ id: "recents", Icon: ClockIcon, translationKey: "categories.recents" },
	{ id: "smileys", Icon: SmileIcon, translationKey: "categories.smileys" },
	{ id: "people", Icon: UserIcon, translationKey: "categories.people" },
	{ id: "animals", Icon: LeafIcon, translationKey: "categories.animals" },
	{ id: "food", Icon: CoffeeIcon, translationKey: "categories.food" },
	{
		id: "activities",
		Icon: GamepadIcon,
		translationKey: "categories.activities",
	},
	{ id: "travel", Icon: PlaneIcon, translationKey: "categories.travel" },
	{ id: "objects", Icon: LightbulbIcon, translationKey: "categories.objects" },
	{ id: "symbols", Icon: BellIcon, translationKey: "categories.symbols" },
	{ id: "flags", Icon: FlagIcon, translationKey: "categories.flags" },
];

/**
 * Read the recent-emoji list from localStorage. Tolerant of missing/corrupt
 * data — we never want this to throw inside a render.
 */
const readRecents = (): readonly string[] => {
	if (typeof window === "undefined") return [];
	try {
		const raw = window.localStorage.getItem(RECENTS_STORAGE_KEY);
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed
			.filter((x): x is string => typeof x === "string")
			.slice(0, RECENTS_LIMIT);
	} catch {
		return [];
	}
};

const writeRecents = (next: readonly string[]) => {
	if (typeof window === "undefined") return;
	try {
		window.localStorage.setItem(RECENTS_STORAGE_KEY, JSON.stringify(next));
	} catch {
		// quota exceeded / private mode — silently ignore
	}
};

/** Pure helper, exported for unit tests. */
export const updateRecents = (
	previous: readonly string[],
	chosen: string,
): readonly string[] => {
	const filtered = previous.filter((e) => e !== chosen);
	return [chosen, ...filtered].slice(0, RECENTS_LIMIT);
};

export const EmojiPicker = ({ onSelect, className }: EmojiPickerProps) => {
	const t = useTranslations("inbox.emojiPicker");
	const [open, setOpen] = useState(false);
	const [activeCategory, setActiveCategory] = useState<
		EmojiCategoryId | "recents"
	>("smileys");
	const [query, setQuery] = useState("");
	const [recents, setRecents] = useState<readonly string[]>([]);
	const searchRef = useRef<HTMLInputElement | null>(null);
	const scrollRef = useRef<HTMLDivElement | null>(null);

	// Load recents when the popover opens.
	useEffect(() => {
		if (open) {
			setRecents(readRecents());
			// Default to recents tab if any exist, otherwise smileys.
			const stored = readRecents();
			setActiveCategory(stored.length > 0 ? "recents" : "smileys");
			const t1 = setTimeout(() => searchRef.current?.focus(), 50);
			return () => clearTimeout(t1);
		}
		setQuery("");
	}, [open]);

	const handleSelect = useCallback(
		(emoji: string) => {
			const next = updateRecents(readRecents(), emoji);
			writeRecents(next);
			setRecents(next);
			onSelect(emoji);
			// Don't auto-close — WhatsApp doesn't either, lets user pick multiple.
		},
		[onSelect],
	);

	const searchResults = useMemo(() => searchEmojis(query, 120), [query]);
	const isSearching = query.trim().length > 0;

	// Map of recent strings → entry metadata so we can render with names.
	const recentEntries = useMemo<readonly EmojiEntry[]>(() => {
		const lookup = new Map<string, EmojiEntry>();
		for (const cat of EMOJI_CATEGORIES) {
			for (const entry of cat.emojis) lookup.set(entry.char, entry);
		}
		return recents
			.map((char) => lookup.get(char))
			.filter((entry): entry is EmojiEntry => entry !== undefined);
	}, [recents]);

	const handleCategoryClick = useCallback((id: EmojiCategoryId | "recents") => {
		setActiveCategory(id);
		setQuery("");
		// Scroll to top of grid when switching categories.
		scrollRef.current?.scrollTo({ top: 0, behavior: "instant" });
	}, []);

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<Button
					variant="ghost"
					size="icon"
					type="button"
					className={cn(
						"size-7 shrink-0 text-muted-foreground hover:text-foreground",
						className,
					)}
					title={t("title")}
					aria-label={t("title")}
				>
					<SmileIcon className="size-4" />
				</Button>
			</PopoverTrigger>
			<PopoverContent
				className="w-80 p-0"
				align="start"
				side="top"
				sideOffset={6}
			>
				<div className="flex flex-col">
					{/* Search input */}
					<div className="flex items-center gap-2 border-b px-3 py-2">
						<SearchIcon className="size-4 shrink-0 text-muted-foreground" />
						<input
							ref={searchRef}
							type="text"
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Escape") {
									e.preventDefault();
									if (query) {
										setQuery("");
									} else {
										setOpen(false);
									}
								}
							}}
							placeholder={t("searchPlaceholder")}
							className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
							aria-label={t("searchPlaceholder")}
						/>
					</div>

					{/* Category tabs */}
					{!isSearching && (
						<div
							className="flex items-center justify-between border-b px-1 py-1"
							role="tablist"
							aria-label={t("categoriesLabel")}
						>
							{CATEGORY_TABS.map((tab) => {
								const isActive = activeCategory === tab.id;
								// Hide recents tab if there are no recents at all.
								if (tab.id === "recents" && recents.length === 0) return null;
								return (
									<button
										key={tab.id}
										type="button"
										role="tab"
										aria-selected={isActive}
										aria-label={t(tab.translationKey)}
										title={t(tab.translationKey)}
										onClick={() => handleCategoryClick(tab.id)}
										className={cn(
											"flex size-7 items-center justify-center rounded-md transition-colors",
											isActive
												? "bg-accent text-foreground"
												: "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
										)}
									>
										<tab.Icon className="size-4" />
									</button>
								);
							})}
						</div>
					)}

					{/* Grid */}
					<ScrollArea className="h-[280px]">
						<div ref={scrollRef} className="p-2">
							{isSearching ? (
								searchResults.length === 0 ? (
									<div className="px-3 py-8 text-center text-sm text-muted-foreground">
										{t("noResults")}
									</div>
								) : (
									<EmojiGrid entries={searchResults} onSelect={handleSelect} />
								)
							) : activeCategory === "recents" ? (
								<EmojiGrid entries={recentEntries} onSelect={handleSelect} />
							) : (
								<EmojiGrid
									entries={
										EMOJI_CATEGORIES.find((c) => c.id === activeCategory)
											?.emojis ?? []
									}
									onSelect={handleSelect}
								/>
							)}
						</div>
					</ScrollArea>
				</div>
			</PopoverContent>
		</Popover>
	);
};

interface EmojiGridProps {
	readonly entries: readonly EmojiEntry[];
	readonly onSelect: (emoji: string) => void;
}

const EmojiGrid = ({ entries, onSelect }: EmojiGridProps) => {
	if (entries.length === 0) {
		return null;
	}
	return (
		<div className="grid grid-cols-8 gap-0.5">
			{entries.map((entry) => (
				<button
					key={`${entry.char}-${entry.name}`}
					type="button"
					onClick={() => onSelect(entry.char)}
					title={entry.name}
					aria-label={entry.name}
					className="flex size-8 items-center justify-center rounded-md text-xl leading-none transition-colors hover:bg-accent focus:bg-accent focus:outline-none"
				>
					{entry.char}
				</button>
			))}
		</div>
	);
};
