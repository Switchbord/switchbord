"use client";

import { cn } from "@repo/design-system/lib/utils";
import { XIcon } from "lucide-react";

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

export const ConversationTabs = ({
	tabs,
	activeId,
	labels,
	onSelect,
	onClose,
}: {
	readonly tabs: readonly InboxConversationTab[];
	readonly activeId: string | null;
	readonly labels: ConversationTabLabels;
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
					return (
						<div
							className={cn(
								"group relative flex h-10 min-w-0 items-center rounded-t-xl border border-b-0 transition-colors",
								active
									? "z-[1] border-border bg-background text-foreground shadow-sm"
									: "border-border/70 bg-card/55 text-muted-foreground hover:bg-background/80 hover:text-foreground",
							)}
							data-active={active ? "true" : "false"}
							data-testid="inbox-conversation-tab"
							key={tab.id}
							style={{ flex: "1 1 160px", maxWidth: 220 }}
						>
							<button
								aria-current={active ? "page" : undefined}
								aria-label={labels.open(tab.title)}
								className="flex h-full min-w-0 flex-1 items-center px-3 text-left text-sm focus-visible:z-10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
								onClick={() => onSelect(tab.id)}
								type="button"
							>
								<span className="min-w-0 flex-1">
									<span className="block truncate font-medium leading-4">
										{tab.title}
									</span>
									{tab.subtitle ? (
										<span className="block truncate text-[11px] leading-3 text-muted-foreground/80">
											{tab.subtitle}
										</span>
									) : null}
								</span>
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
