"use client";

import { cn } from "@repo/design-system/lib/utils";
import { MessageSquareIcon, SearchIcon, XIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatDate } from "@/lib/format-date";

// ─── Types ────────────────────────────────────────────────────────────────

interface MessageSearchResultItem {
	readonly id: string;
	readonly conversationId: string;
	readonly body: string;
	readonly senderType: string;
	readonly createdAt: string;
	readonly rank: number;
}

interface ConversationSearchResultItem {
	readonly conversationId: string;
	readonly contactName: string;
	readonly lastMessageAt: string;
	readonly matchCount: number;
	readonly topMatch: string;
}

type SearchType = "messages" | "conversations";

// ─── Phoneish query detection (mirrors server-side adapter) ────────────────

const digitsOnly = (value: string): string => value.replace(/\D+/g, "");

const isPhoneishQuery = (value: string): boolean => {
	const trimmed = value.trim();
	if (!trimmed) return false;
	const digits = digitsOnly(trimmed);
	if (digits.length < 4) return false;
	return digits.length / trimmed.length >= 0.5;
};

const isEmailishQuery = (value: string): boolean => {
	const trimmed = value.trim();
	if (!trimmed) return false;
	if (!trimmed.includes("@")) return false;
	// Lightweight operator-intent heuristic for inbox search. We keep the
	// front-end check loose (mirroring the backend's `trimmed.includes("@")`
	// gate in message-search.ts) so internal/intranet email-like queries
	// (`alice@localhost`, `bob@intranet`) auto-route the same way as
	// fully-qualified ones. Require non-empty local AND domain segments to
	// avoid auto-routing typos like `@`, `foo@`, or `@bar`.
	return /^[^\s@]+@[^\s@]+$/.test(trimmed);
};

// ─── Highlight matching terms ──────────────────────────────────────────────

const highlightMatches = (text: string, query: string): React.ReactNode => {
	if (!query.trim()) return text;

	const terms = query
		.toLowerCase()
		.split(/\s+/)
		.filter((t) => t.length > 0);
	if (terms.length === 0) return text;

	// Build a regex that matches any of the search terms (case-insensitive)
	const pattern = terms
		.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
		.join("|");
	const regex = new RegExp(`(${pattern})`, "gi");

	const parts = text.split(regex);
	return parts.map((part, index) => {
		const isMatch = terms.some((t) => part.toLowerCase() === t);
		if (isMatch) {
			return (
				<mark
					// biome-ignore lint/suspicious/noArrayIndexKey: index key is acceptable here
					key={index}
					className="bg-yellow-200 dark:bg-yellow-800 rounded-sm px-0.5"
				>
					{part}
				</mark>
			);
		}
		return part;
	});
};

// ─── Format relative time ──────────────────────────────────────────────────

const formatRelativeTime = (
	dateStr: string,
	t: ReturnType<typeof useTranslations>,
	numberFormatter: Intl.NumberFormat,
): string => {
	const now = Date.now();
	const then = new Date(dateStr).getTime();
	const diffMs = now - then;

	if (diffMs < 60_000) return t("justNow");
	if (diffMs < 3_600_000) {
		return t("minutesAgo", {
			count: numberFormatter.format(Math.floor(diffMs / 60_000)),
		});
	}
	if (diffMs < 86_400_000) {
		return t("hoursAgo", {
			count: numberFormatter.format(Math.floor(diffMs / 3_600_000)),
		});
	}
	if (diffMs < 604_800_000) {
		return t("daysAgo", {
			count: numberFormatter.format(Math.floor(diffMs / 86_400_000)),
		});
	}
	return formatDate(dateStr);
};

// ─── Props ────────────────────────────────────────────────────────────────

interface MessageSearchProps {
	/** Called when a result is clicked; passes conversationId to navigate to */
	onSelectConversation: (conversationId: string) => void;
	/** External ref for the search input (e.g. for keyboard shortcut focus) */
	searchInputRef?: React.RefObject<HTMLInputElement | null>;
	/** Optional className for the wrapper */
	className?: string;
}

// ─── Component ─────────────────────────────────────────────────────────────

export const MessageSearch = ({
	onSelectConversation,
	searchInputRef,
	className,
}: MessageSearchProps) => {
	const t = useTranslations("inbox.messageSearch");
	const locale = useLocale();
	const numberFormatter = useMemo(
		() => new Intl.NumberFormat(locale),
		[locale],
	);
	const [query, setQuery] = useState("");
	const [searchType, setSearchType] = useState<SearchType>("messages");
	// Tracks whether the operator explicitly toggled the type. When false,
	// phoneish queries auto-route to "conversations" (contact-name/phone match).
	const [userPickedType, setUserPickedType] = useState(false);
	const [messageResults, setMessageResults] = useState<
		MessageSearchResultItem[]
	>([]);
	const [conversationResults, setConversationResults] = useState<
		ConversationSearchResultItem[]
	>([]);
	const [total, setTotal] = useState(0);
	const [isSearching, setIsSearching] = useState(false);
	const [isExpanded, setIsExpanded] = useState(false);
	const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const internalInputRef = useRef<HTMLInputElement | null>(null);

	// Merge external ref
	const inputRef = searchInputRef ?? internalInputRef;

	const performSearch = useCallback(
		async (searchQuery: string, type: SearchType) => {
			if (!searchQuery.trim()) {
				setMessageResults([]);
				setConversationResults([]);
				setTotal(0);
				return;
			}

			setIsSearching(true);
			try {
				const params = new URLSearchParams({
					q: searchQuery,
					type,
					limit: type === "conversations" ? "50" : "20",
					offset: "0",
				});

				const response = await fetch(`/api/search?${params.toString()}`);
				if (!response.ok) {
					return;
				}

				const data = (await response.json()) as {
					results: MessageSearchResultItem[] | ConversationSearchResultItem[];
					total: number;
				};

				if (type === "messages") {
					setMessageResults(data.results as MessageSearchResultItem[]);
					setConversationResults([]);
				} else {
					setConversationResults(
						data.results as ConversationSearchResultItem[],
					);
					setMessageResults([]);
				}
				setTotal(data.total);
			} catch {
				// Silently ignore search failures
			} finally {
				setIsSearching(false);
			}
		},
		[],
	);

	// Debounced search trigger
	useEffect(() => {
		if (debounceRef.current) {
			clearTimeout(debounceRef.current);
		}

		if (!query.trim()) {
			setMessageResults([]);
			setConversationResults([]);
			setTotal(0);
			return;
		}

		// Auto-route phone-like, email-like, OR multi-word queries to the
		// conversations path (contact + message-body + combined contact-token /
		// message-token search) unless the operator manually picked a type. A
		// multi-word query like "Maria invoice" is the combined-search case:
		// part matches a contact, part matches a message in that conversation.
		const isMultiWord = query.trim().split(/\s+/).filter(Boolean).length > 1;
		const effectiveType: SearchType =
			!userPickedType &&
			(isPhoneishQuery(query) || isEmailishQuery(query) || isMultiWord)
				? "conversations"
				: searchType;
		if (effectiveType !== searchType) {
			setSearchType(effectiveType);
			// Let the next effect tick handle the search with the new type.
			return;
		}

		debounceRef.current = setTimeout(() => {
			void performSearch(query, searchType);
		}, 300);

		return () => {
			if (debounceRef.current) {
				clearTimeout(debounceRef.current);
			}
		};
	}, [query, searchType, userPickedType, performSearch]);

	const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		setQuery(e.target.value);
		if (!isExpanded && e.target.value.trim()) {
			setIsExpanded(true);
		}
	};

	const handleClear = () => {
		setQuery("");
		setMessageResults([]);
		setConversationResults([]);
		setTotal(0);
		setIsExpanded(false);
		setUserPickedType(false);
		inputRef.current?.focus();
	};

	const handleSelectMessage = (conversationId: string) => {
		onSelectConversation(conversationId);
		handleClear();
	};

	const handleToggleType = () => {
		setUserPickedType(true);
		setSearchType((prev) =>
			prev === "messages" ? "conversations" : "messages",
		);
	};

	const hasResults =
		messageResults.length > 0 || conversationResults.length > 0;

	return (
		<div className={cn("flex flex-col", className)}>
			{/* Search input */}
			<div className="relative">
				<SearchIcon className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-sidebar-foreground/40" />
				<input
					id="inbox-conversation-search"
					name="inbox-conversation-search"
					ref={inputRef}
					type="text"
					placeholder={t("placeholder")}
					value={query}
					onChange={handleInputChange}
					onFocus={() => {
						if (query.trim()) setIsExpanded(true);
					}}
					className="h-8 w-full rounded-md border border-sidebar-border bg-sidebar pl-8 pr-7 text-xs text-sidebar-foreground placeholder:text-sidebar-foreground/40 focus:outline-none focus:ring-1 focus:ring-sidebar-foreground/20"
				/>
				{query && (
					<button
						type="button"
						onClick={handleClear}
						className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-sidebar-foreground/40 hover:text-sidebar-foreground"
					>
						<XIcon className="size-3" />
					</button>
				)}
			</div>

			{/* Search results panel */}
			{isExpanded && query.trim() && (
				<div className="mt-1 max-h-72 overflow-y-auto rounded-md border border-sidebar-border/60 bg-sidebar">
					{/* Toggle between message and conversation results */}
					<div className="flex items-center gap-1 border-b border-sidebar-border/60 px-2 py-1.5">
						<button
							type="button"
							onClick={() => handleToggleType()}
							className={cn(
								"rounded px-2 py-0.5 text-[10px] font-medium transition-colors",
								searchType === "messages"
									? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400"
									: "text-sidebar-foreground/50 hover:text-sidebar-foreground",
							)}
						>
							{t("messages")}
						</button>
						<button
							type="button"
							onClick={() => handleToggleType()}
							className={cn(
								"rounded px-2 py-0.5 text-[10px] font-medium transition-colors",
								searchType === "conversations"
									? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400"
									: "text-sidebar-foreground/50 hover:text-sidebar-foreground",
							)}
						>
							{t("conversations")}
						</button>
						<span className="ml-auto text-[10px] text-sidebar-foreground/40">
							{isSearching
								? t("searching")
								: total > 0
									? t("resultCount", {
											count: total,
											formattedCount: numberFormatter.format(total),
										})
									: t("noResults")}
						</span>
					</div>

					{/* Message results */}
					{searchType === "messages" && messageResults.length > 0 && (
						<div className="flex flex-col">
							{messageResults.map((result) => (
								<button
									key={result.id}
									type="button"
									onClick={() => handleSelectMessage(result.conversationId)}
									className="flex flex-col gap-0.5 px-3 py-2 text-left transition-colors hover:bg-sidebar-accent/60 border-b border-sidebar-border/30 last:border-b-0"
								>
									<div className="flex items-center justify-between gap-2">
										<span className="text-[10px] font-medium text-sidebar-foreground/50">
											{result.senderType === "inbound"
												? t("inbound")
												: t("outbound")}
										</span>
										<time className="text-[10px] text-sidebar-foreground/40">
											{formatRelativeTime(result.createdAt, t, numberFormatter)}
										</time>
									</div>
									<span className="line-clamp-2 text-xs text-sidebar-foreground/80">
										{highlightMatches(result.body, query)}
									</span>
								</button>
							))}
						</div>
					)}

					{/* Conversation results */}
					{searchType === "conversations" && conversationResults.length > 0 && (
						<div className="flex flex-col">
							{conversationResults.map((result) => (
								<button
									key={result.conversationId}
									type="button"
									onClick={() => handleSelectMessage(result.conversationId)}
									className="flex flex-col gap-0.5 px-3 py-2 text-left transition-colors hover:bg-sidebar-accent/60 border-b border-sidebar-border/30 last:border-b-0"
								>
									<div className="flex items-center justify-between gap-2">
										<span className="text-xs font-medium text-sidebar-foreground">
											{result.contactName}
										</span>
										<span className="text-[10px] text-sidebar-foreground/40">
											{t("matchCount", {
												count: result.matchCount,
												formattedCount: numberFormatter.format(
													result.matchCount,
												),
											})}
										</span>
									</div>
									<span className="line-clamp-1 text-xs text-sidebar-foreground/60">
										{highlightMatches(result.topMatch, query)}
									</span>
									<time className="text-[10px] text-sidebar-foreground/40">
										{formatRelativeTime(
											result.lastMessageAt,
											t,
											numberFormatter,
										)}
									</time>
								</button>
							))}
						</div>
					)}

					{/* Empty state */}
					{!isSearching && !hasResults && query.trim() && (
						<div className="flex flex-col items-center gap-1 px-3 py-4 text-sidebar-foreground/40">
							<MessageSquareIcon className="size-4" />
							<span className="text-xs">{t("noMessagesFound")}</span>
							{(isPhoneishQuery(query) || isEmailishQuery(query)) && (
								<span className="text-[10px]">{t("noPhoneMatch")}</span>
							)}
						</div>
					)}
				</div>
			)}
		</div>
	);
};
