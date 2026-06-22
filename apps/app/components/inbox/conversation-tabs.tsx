"use client";

import { cn } from "@repo/design-system/lib/utils";
import { XIcon } from "lucide-react";
<<<<<<< HEAD
import { GbAgentDraftStatusIndicator } from "./gb-agent-draft-status-indicator";
=======
>>>>>>> bord-818-proactive-draft

export const MAX_INBOX_CONVERSATION_TABS = 8;

export type InboxConversationTab = {
	readonly id: string;
	readonly title: string;
	readonly subtitle?: string | null;
};

type ConversationTabLabels = {
	readonly ariaLabel: string;
	readonly open: (title: string) => string;
	readonly close: (title: string) => string;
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
	return [...tabs, nextTab].slice(-MAX_INBOX_CONVERSATION_TABS);
};

<<<<<<< HEAD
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
		return parsed
			.filter(isInboxConversationTab)
			.slice(-MAX_INBOX_CONVERSATION_TABS);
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
		storage.setItem(
			inboxTabsStorageKey(workspaceId),
			JSON.stringify(tabs.slice(-MAX_INBOX_CONVERSATION_TABS)),
		);
	} catch {
		// ignore
	}
};

=======
>>>>>>> bord-818-proactive-draft
export const ConversationTabs = ({
	tabs,
	activeId,
	labels,
<<<<<<< HEAD
	unreadConversationIds,
=======
>>>>>>> bord-818-proactive-draft
	onSelect,
	onClose,
}: {
	readonly tabs: readonly InboxConversationTab[];
	readonly activeId: string | null;
	readonly labels: ConversationTabLabels;
<<<<<<< HEAD
	// Conversation ids with unread inbound messages — their tab gets a green
	// highlight so an unread chat stays top-of-mind even after it sorts out of
	// view in the list. The active conversation is never in this set.
	readonly unreadConversationIds?: ReadonlySet<string>;
=======
>>>>>>> bord-818-proactive-draft
	readonly onSelect: (conversationId: string) => void;
	readonly onClose: (conversationId: string) => void;
}) => {
	if (tabs.length === 0) return null;

	return (
		<div className="flex-none border-b border-border/70 bg-muted/35 px-3 pt-2">
			<nav
				aria-label={labels.ariaLabel}
				className="flex min-w-0 items-end gap-1 overflow-hidden"
			>
				{tabs.map((tab) => {
					const active = tab.id === activeId;
<<<<<<< HEAD
					const unread = unreadConversationIds?.has(tab.id) ?? false;
=======
>>>>>>> bord-818-proactive-draft
					return (
						<div
							className={cn(
								"group relative flex h-10 min-w-0 items-center rounded-t-xl border border-b-0 transition-colors",
								active
									? "z-[1] border-border bg-background text-foreground shadow-sm"
<<<<<<< HEAD
									: unread
										? // Match the conversation-pane unread treatment exactly: the
											// emerald fill (unreadThreadHighlight) + an emerald accent on
											// the TOP edge (the tab analog of the row's left border).
											"border-emerald-500/40 border-t-2 border-t-emerald-500 bg-emerald-50/75 text-foreground hover:bg-emerald-50 dark:bg-emerald-500/10"
										: "border-border/70 bg-card/55 text-muted-foreground hover:bg-background/80 hover:text-foreground",
							)}
							data-active={active ? "true" : "false"}
							data-testid="inbox-conversation-tab"
							data-unread={unread ? "true" : undefined}
=======
									: "border-border/70 bg-card/55 text-muted-foreground hover:bg-background/80 hover:text-foreground",
							)}
							data-active={active ? "true" : "false"}
							data-testid="inbox-conversation-tab"
>>>>>>> bord-818-proactive-draft
							key={tab.id}
							style={{ flex: "1 1 160px", maxWidth: 220 }}
						>
							<button
								aria-current={active ? "page" : undefined}
								aria-label={labels.open(tab.title)}
<<<<<<< HEAD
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
											unread ? "font-semibold" : "font-medium",
										)}
									>
=======
								className="flex h-full min-w-0 flex-1 items-center px-3 text-left text-sm focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
								onClick={() => onSelect(tab.id)}
								type="button"
							>
								<span className="min-w-0 flex-1">
									<span className="block truncate font-medium leading-4">
>>>>>>> bord-818-proactive-draft
										{tab.title}
									</span>
									{tab.subtitle ? (
										<span className="block truncate text-[11px] leading-3 text-muted-foreground/80">
											{tab.subtitle}
										</span>
									) : null}
								</span>
<<<<<<< HEAD
								{/* GB-Agent "Draft with me" generation status for this tab's
								    chat: purple oscillating while in-flight, then green
								    (ready) / amber (handoff) / red (failed). Self-hides when
								    idle. Mirrors the conversation-list-row + header badge. */}
								<GbAgentDraftStatusIndicator
									className="shrink-0"
									conversationId={tab.id}
								/>
=======
>>>>>>> bord-818-proactive-draft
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
		</div>
	);
};
