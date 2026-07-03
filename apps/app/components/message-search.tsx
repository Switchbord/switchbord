"use client";

import { cn } from "@repo/design-system/lib/utils";
import { MessageSquareIcon, SearchIcon, XIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatDate } from "@/lib/format-date";

// ─── Types ────────────────────────────────────────────────────────────────

export type SearchMatchedField = "message" | "name" | "phone" | "email";

interface ConversationSearchResultItem {
	readonly conversationId: string;
	readonly contactName: string;
	readonly lastMessageAt: string;
	readonly matchCount: number;
	readonly topMatch: string;
	readonly topMessageId?: string | null;
	readonly topMessageCreatedAt?: string | null;
	readonly topMessageDirection?: string | null;
	readonly score?: number;
	readonly matchedFields?: readonly SearchMatchedField[];
}

export interface SearchHitSelection {
	readonly conversationId: string;
	readonly messageId?: string | null;
	readonly messageCreatedAt?: string | null;
	readonly query: string;
	readonly matchedFields?: readonly SearchMatchedField[];
}

// ─── Phoneish query detection (mirrors server-side adapter) ────────────────

const digitsOnly = (value: string): string => value.replace(/\D+/g, "");

const isPhoneishQuery = (value: string): boolean => {
	const trimmed = value.trim();
	if (!trimmed) return false;
	const digits = digitsOnly(trimmed);
	if (digits.length < 3) return false;
	return digits.length / trimmed.length >= 0.5;
};

const isEmailishQuery = (value: string): boolean => {
	const trimmed = value.trim();
	if (!trimmed) return false;
	if (!trimmed.includes("@")) return false;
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

const fieldLabelKey = (
	field: NonNullable<ConversationSearchResultItem["matchedFields"]>[number],
) => {
	switch (field) {
		case "name":
			return "fieldName";
		case "phone":
			return "fieldPhone";
		case "email":
			return "fieldEmail";
		case "message":
			return "fieldMessage";
	}
};

// ─── Props ────────────────────────────────────────────────────────────────

interface MessageSearchProps {
	/** Called when a result is clicked; passes conversationId to navigate to */
	onSelectConversation?: (conversationId: string) => void;
	/** Called with the full search result context, including message anchors. */
	onSelectSearchHit?: (selection: SearchHitSelection) => void;
	/** External ref for the search input (e.g. for keyboard shortcut focus) */
	searchInputRef?: React.RefObject<HTMLInputElement | null>;
	/** Optional className for the wrapper */
	className?: string;
}

// ─── Component ─────────────────────────────────────────────────────────────

export const MessageSearch = ({
	onSelectConversation,
	onSelectSearchHit,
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
	const [results, setResults] = useState<ConversationSearchResultItem[]>([]);
	const [total, setTotal] = useState(0);
	const [isSearching, setIsSearching] = useState(false);
	const [isExpanded, setIsExpanded] = useState(false);
	const [hasError, setHasError] = useState(false);
	const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const requestSeqRef = useRef(0);
	const abortRef = useRef<AbortController | null>(null);
	const internalInputRef = useRef<HTMLInputElement | null>(null);

	// Merge external ref
	const inputRef = searchInputRef ?? internalInputRef;

	const performSearch = useCallback(async (searchQuery: string) => {
		if (!searchQuery.trim()) {
			setResults([]);
			setTotal(0);
			setHasError(false);
			return;
		}

		const seq = requestSeqRef.current + 1;
		requestSeqRef.current = seq;
		abortRef.current?.abort();
		const controller = new AbortController();
		abortRef.current = controller;
		setIsSearching(true);
		setHasError(false);
		try {
			const params = new URLSearchParams({
				q: searchQuery,
				type: "conversations",
				limit: "50",
				offset: "0",
			});

			const response = await fetch(`/api/search?${params.toString()}`, {
				signal: controller.signal,
			});
			if (!response.ok) {
				if (requestSeqRef.current === seq) setHasError(true);
				return;
			}

			const data = (await response.json()) as {
				results: ConversationSearchResultItem[];
				total: number;
			};

			if (requestSeqRef.current !== seq) return;
			setResults(data.results ?? []);
			setTotal(data.total ?? 0);
		} catch (error) {
			if (error instanceof DOMException && error.name === "AbortError") return;
			if (requestSeqRef.current === seq) setHasError(true);
		} finally {
			if (requestSeqRef.current === seq) setIsSearching(false);
		}
	}, []);

	// Debounced search trigger
	useEffect(() => {
		if (debounceRef.current) {
			clearTimeout(debounceRef.current);
		}

		if (!query.trim()) {
			abortRef.current?.abort();
			setResults([]);
			setTotal(0);
			setHasError(false);
			setIsSearching(false);
			return;
		}

		debounceRef.current = setTimeout(() => {
			void performSearch(query);
		}, 300);

		return () => {
			if (debounceRef.current) {
				clearTimeout(debounceRef.current);
			}
		};
	}, [query, performSearch]);

	useEffect(
		() => () => {
			abortRef.current?.abort();
		},
		[],
	);

	const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
		setQuery(e.target.value);
		if (!isExpanded && e.target.value.trim()) {
			setIsExpanded(true);
		}
	};

	const handleClear = () => {
		abortRef.current?.abort();
		setQuery("");
		setResults([]);
		setTotal(0);
		setIsExpanded(false);
		setHasError(false);
		inputRef.current?.focus();
	};

	const handleSelectMessage = (result: ConversationSearchResultItem) => {
		onSelectSearchHit?.({
			conversationId: result.conversationId,
			messageId: result.topMessageId,
			messageCreatedAt: result.topMessageCreatedAt,
			query,
			matchedFields: result.matchedFields,
		});
		onSelectConversation?.(result.conversationId);
		handleClear();
	};

	const hasResults = results.length > 0;
	const showNoMatchHint = isPhoneishQuery(query) || isEmailishQuery(query);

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
					<div className="flex items-center gap-2 border-b border-sidebar-border/60 px-2 py-1.5">
						<span className="text-[10px] font-medium text-sidebar-foreground/60">
							{t("allInbox")}
						</span>
						<span className="ml-auto text-[10px] text-sidebar-foreground/40">
							{isSearching
								? t("searching")
								: hasError
									? t("searchError")
									: total > 0
										? t("resultCount", {
												count: total,
												formattedCount: numberFormatter.format(total),
											})
										: t("noResults")}
						</span>
					</div>

					{results.length > 0 && (
						<div className="flex flex-col">
							{results.map((result) => (
								<button
									key={result.conversationId}
									type="button"
									onClick={() => handleSelectMessage(result)}
									className="flex flex-col gap-1 px-3 py-2 text-left transition-colors hover:bg-sidebar-accent/60 border-b border-sidebar-border/30 last:border-b-0"
								>
									<div className="flex items-center justify-between gap-2">
										<span className="truncate text-xs font-medium text-sidebar-foreground">
											{result.contactName}
										</span>
										<span className="shrink-0 text-[10px] text-sidebar-foreground/40">
											{t("matchCount", {
												count: result.matchCount,
												formattedCount: numberFormatter.format(
													result.matchCount,
												),
											})}
										</span>
									</div>
									{result.matchedFields && result.matchedFields.length > 0 ? (
										<div className="flex flex-wrap gap-1">
											{result.matchedFields.map((field) => (
												<span
													key={field}
													className="rounded-full border border-sidebar-border/70 px-1.5 py-0 text-[9px] uppercase tracking-wide text-sidebar-foreground/45"
												>
													{t(fieldLabelKey(field))}
												</span>
											))}
										</div>
									) : null}
									<span className="line-clamp-2 text-xs text-sidebar-foreground/70">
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
					{!isSearching && !hasResults && query.trim() && !hasError && (
						<div className="flex flex-col items-center gap-1 px-3 py-4 text-sidebar-foreground/40">
							<MessageSquareIcon className="size-4" />
							<span className="text-xs">{t("noMessagesFound")}</span>
							{showNoMatchHint && (
								<span className="text-[10px]">{t("noPhoneMatch")}</span>
							)}
						</div>
					)}
				</div>
			)}
		</div>
	);
};
