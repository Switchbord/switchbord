"use client";

import { cn } from "@repo/design-system/lib/utils";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { GbAgentDraftStatusIndicator } from "./gb-agent-draft-status-indicator";

export const COMPRESSED_INBOX_CONVERSATION_TAB_COUNT = 10;

export type InboxConversationTab = {
	readonly id: string;
	readonly title: string;
	readonly subtitle?: string | null;
};

type ConversationTabLabels = {
	readonly ariaLabel: string;
	readonly open: (title: string) => string;
	readonly close: (title: string) => string;
	readonly previous: string;
	readonly next: string;
};

export const upsertInboxConversationTab = (
	tabs: readonly InboxConversationTab[],
	nextTab: InboxConversationTab,
): readonly InboxConversationTab[] => {
	const existingIndex = tabs.findIndex((tab) => tab.id === nextTab.id);
	if (existingIndex >= 0) {
		const existing = tabs[existingIndex];
		if (
			existing?.title === nextTab.title &&
			existing.subtitle === nextTab.subtitle
		) {
			return tabs;
		}
		return tabs.map((tab) => (tab.id === nextTab.id ? nextTab : tab));
	}
	return [...tabs, nextTab];
};

export const removeInboxConversationTab = (
	tabs: readonly InboxConversationTab[],
	conversationId: string,
): {
	readonly removed: boolean;
	readonly nextTabs: readonly InboxConversationTab[];
	readonly fallbackTab?: InboxConversationTab;
} => {
	const tabIndex = tabs.findIndex((tab) => tab.id === conversationId);
	if (tabIndex < 0) {
		return { removed: false, nextTabs: tabs };
	}
	const nextTabs = tabs.filter((tab) => tab.id !== conversationId);
	return {
		removed: true,
		nextTabs,
		// Prefer the tab immediately to the right of the closed tab. After removal,
		// it now lives at the same index. If the closed tab was the last one, fall
		// back left as the only remaining adjacent option.
		fallbackTab: nextTabs[tabIndex] ?? nextTabs[tabIndex - 1] ?? nextTabs[0],
	};
};

// ---------------------------------------------------------------------------
// Tab persistence (per-workspace, per-browser via localStorage)
// ---------------------------------------------------------------------------
// The inbox remounts on its own fairly often (server-component refreshes,
// realtime-driven re-renders, plain F5). Without persistence the tab strip
// resets to just the open conversation every time, which is jarring. We store
// the open tabs per workspace so they survive refreshes/remounts. Stale tabs
// (conversations that no longer load) are filtered out by the caller on
// hydration, so a deleted/archived conversation can't resurrect a dead tab.

export const INBOX_TABS_STORAGE_PREFIX = "switchbord.inbox.tabs.";

const inboxTabsStorageKey = (workspaceId: string): string =>
	`${INBOX_TABS_STORAGE_PREFIX}${workspaceId}`;

const isInboxConversationTab = (
	value: unknown,
): value is InboxConversationTab => {
	if (!value || typeof value !== "object") return false;
	const tab = value as Record<string, unknown>;
	return (
		typeof tab.id === "string" &&
		tab.id.length > 0 &&
		typeof tab.title === "string" &&
		(tab.subtitle === undefined ||
			tab.subtitle === null ||
			typeof tab.subtitle === "string")
	);
};

/** Read persisted tabs for a workspace (SSR-safe). Exported for tests. */
export const readPersistedInboxTabs = (
	workspaceId: string,
	storage: Storage | null = typeof window === "undefined"
		? null
		: window.localStorage,
): readonly InboxConversationTab[] => {
	if (!storage || !workspaceId) return [];
	try {
		const raw = storage.getItem(inboxTabsStorageKey(workspaceId));
		if (!raw) return [];
		const parsed: unknown = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		return parsed.filter(isInboxConversationTab);
	} catch {
		// ignore storage / parse errors (private mode, quota, corrupt value)
		return [];
	}
};

/** Persist the open tabs for a workspace (SSR-safe). Exported for tests. */
export const writePersistedInboxTabs = (
	workspaceId: string,
	tabs: readonly InboxConversationTab[],
	storage: Storage | null = typeof window === "undefined"
		? null
		: window.localStorage,
): void => {
	if (!storage || !workspaceId) return;
	try {
		storage.setItem(inboxTabsStorageKey(workspaceId), JSON.stringify(tabs));
	} catch {
		// ignore
	}
};

export const ConversationTabs = ({
	tabs,
	activeId,
	labels,
	unreadConversationIds,
	onSelect,
	onClose,
}: {
	readonly tabs: readonly InboxConversationTab[];
	readonly activeId: string | null;
	readonly labels: ConversationTabLabels;
	// Conversation ids with unread inbound messages — their tab gets a green
	// highlight so an unread chat stays top-of-mind even after it sorts out of
	// view in the list. The active conversation is never in this set.
	readonly unreadConversationIds?: ReadonlySet<string>;
	readonly onSelect: (conversationId: string) => void;
	readonly onClose: (conversationId: string) => void;
}) => {
	const scrollContainerRef = useRef<HTMLElement | null>(null);
	const scrollable = tabs.length > COMPRESSED_INBOX_CONVERSATION_TAB_COUNT;
	const [canScrollLeft, setCanScrollLeft] = useState(false);
	const [canScrollRight, setCanScrollRight] = useState(false);

	const syncScrollState = useCallback(() => {
		const node = scrollContainerRef.current;
		if (!node || !scrollable) {
			setCanScrollLeft(false);
			setCanScrollRight(false);
			return;
		}
		const maxScrollLeft = node.scrollWidth - node.clientWidth;
		setCanScrollLeft(node.scrollLeft > 1);
		setCanScrollRight(node.scrollLeft < maxScrollLeft - 1);
	}, [scrollable]);

	useEffect(() => {
		syncScrollState();
		if (!scrollable) return;
		const node = scrollContainerRef.current;
		if (!node) return;
		node.addEventListener("scroll", syncScrollState, { passive: true });
		window.addEventListener("resize", syncScrollState);
		const resizeObserver =
			typeof ResizeObserver === "undefined"
				? null
				: new ResizeObserver(syncScrollState);
		resizeObserver?.observe(node);
		return () => {
			node.removeEventListener("scroll", syncScrollState);
			window.removeEventListener("resize", syncScrollState);
			resizeObserver?.disconnect();
		};
	}, [scrollable, syncScrollState, tabs.length]);

	useEffect(() => {
		const activeTab = scrollContainerRef.current?.querySelector<HTMLElement>(
			'[data-active="true"]',
		);
		if (typeof activeTab?.scrollIntoView === "function") {
			activeTab.scrollIntoView({
				block: "nearest",
				inline: "center",
				behavior: scrollable ? "smooth" : "auto",
			});
		}
		window.setTimeout(syncScrollState, 0);
	}, [activeId, scrollable, syncScrollState]);

	const scrollByPage = useCallback(
		(direction: -1 | 1) => {
			const node = scrollContainerRef.current;
			if (!node) return;
			const delta =
				direction * Math.max(160, Math.floor(node.clientWidth * 0.8));
			if (typeof node.scrollBy === "function") {
				node.scrollBy({ left: delta, behavior: "smooth" });
			} else {
				node.scrollLeft += delta;
			}
			window.setTimeout(syncScrollState, 0);
		},
		[syncScrollState],
	);

	if (tabs.length === 0) return null;

	return (
		<div className="flex-none border-b border-border/70 bg-muted/35 px-3 pt-2">
			<div className="flex min-w-0 items-end gap-1">
				{scrollable ? (
					<button
						aria-label={labels.previous}
						className="inline-flex h-10 w-8 shrink-0 items-center justify-center rounded-t-xl border border-b-0 border-border/70 bg-card/55 text-muted-foreground transition hover:bg-background/80 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35"
						disabled={!canScrollLeft}
						onClick={() => scrollByPage(-1)}
						type="button"
					>
						<ChevronLeftIcon aria-hidden="true" className="size-4" />
					</button>
				) : null}
				<nav
					aria-label={labels.ariaLabel}
					className={cn(
						"flex min-w-0 flex-1 items-end gap-1",
						scrollable
							? "overflow-x-auto overscroll-x-contain scroll-smooth [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
							: "overflow-hidden",
					)}
					data-scrollable={scrollable ? "true" : undefined}
					ref={scrollContainerRef}
				>
					{tabs.map((tab) => {
						const active = tab.id === activeId;
						const unread = unreadConversationIds?.has(tab.id) ?? false;
						return (
							<div
								className={cn(
									"group relative flex h-10 min-w-0 items-center rounded-t-xl border border-b-0 transition-colors",
									active
										? "z-[2] border-emerald-500/60 border-t-2 border-t-emerald-500 bg-emerald-50 text-emerald-950 shadow-sm ring-1 ring-emerald-500/20 dark:bg-emerald-500/15 dark:text-emerald-50"
										: unread
											? // Match the conversation-pane unread treatment exactly: the
												// emerald fill (unreadThreadHighlight) + an emerald accent on
												// the TOP edge (the tab analog of the row's left border).
												"border-emerald-500/40 border-t-2 border-t-emerald-500 bg-emerald-50/75 text-foreground hover:bg-emerald-50 dark:bg-emerald-500/10"
											: "border-border/70 bg-card/55 text-muted-foreground hover:bg-background/80 hover:text-foreground",
								)}
								data-active={active ? "true" : "false"}
								data-compressed={!scrollable ? "true" : undefined}
								data-testid="inbox-conversation-tab"
								data-unread={unread ? "true" : undefined}
								key={tab.id}
								style={
									scrollable
										? {
												flexBasis: 160,
												flexGrow: 0,
												flexShrink: 0,
												maxWidth: 220,
											}
										: {
												flexBasis: 0,
												flexGrow: 1,
												flexShrink: 1,
												maxWidth: 220,
											}
								}
							>
								<button
									aria-current={active ? "page" : undefined}
									aria-label={labels.open(tab.title)}
									className="flex h-full min-w-0 flex-1 items-center gap-1.5 px-3 text-left text-sm focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									onClick={() => onSelect(tab.id)}
									type="button"
								>
									{unread ? (
										<span
											aria-hidden="true"
											className="size-1.5 shrink-0 rounded-full bg-emerald-500"
											data-testid="inbox-conversation-tab-unread"
										/>
									) : null}
									<span className="min-w-0 flex-1">
										<span
											className={cn(
												"block truncate leading-4",
												active || unread ? "font-semibold" : "font-medium",
											)}
										>
											{tab.title}
										</span>
										{tab.subtitle ? (
											<span className="block truncate text-[11px] leading-3 text-muted-foreground/80">
												{tab.subtitle}
											</span>
										) : null}
									</span>
									{/* GB-Agent "Draft with me" generation status for this tab's
									    chat: purple oscillating while in-flight, then green
									    (ready) / amber (handoff) / red (failed). Self-hides when
									    idle. Mirrors the conversation-list-row + header badge. */}
									<GbAgentDraftStatusIndicator
										className="shrink-0"
										conversationId={tab.id}
									/>
								</button>
								<button
									aria-label={labels.close(tab.title)}
									className="mr-1 inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground opacity-70 transition hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-hover:opacity-100"
									onClick={() => onClose(tab.id)}
									type="button"
								>
									<XIcon aria-hidden="true" className="size-3.5" />
								</button>
							</div>
						);
					})}
				</nav>
				{scrollable ? (
					<button
						aria-label={labels.next}
						className="inline-flex h-10 w-8 shrink-0 items-center justify-center rounded-t-xl border border-b-0 border-border/70 bg-card/55 text-muted-foreground transition hover:bg-background/80 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-35"
						disabled={!canScrollRight}
						onClick={() => scrollByPage(1)}
						type="button"
					>
						<ChevronRightIcon aria-hidden="true" className="size-4" />
					</button>
				) : null}
			</div>
		</div>
	);
};
