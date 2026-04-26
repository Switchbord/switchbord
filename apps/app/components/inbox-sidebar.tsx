"use client";

import type { ConversationLabel } from "@repo/database";
import { EmptyState } from "@repo/design-system/components/empty-state";
import { Kbd } from "@repo/design-system/components/ui/kbd";
import { RelativeTime } from "@repo/design-system/components/ui/relative-time";
import {
	SidebarContent,
	SidebarGroup,
	SidebarGroupContent,
} from "@repo/design-system/components/ui/sidebar";
import { cn } from "@repo/design-system/lib/utils";
import type { Conversation } from "@repo/domain";
import {
	BellOff,
	CheckCheck,
	Clock,
	Inbox,
	MessageSquare,
	MessageSquareIcon,
	PanelLeftIcon,
	User,
	XCircle,
} from "lucide-react";
import { useState } from "react";
import {
	isMutedAt,
	sortConversationsByInboxPriority,
} from "./inbox/conversation-actions-menu";
import { LabelBadge } from "./label-badge";
import { MessageSearch } from "./message-search";
import { SLAIndicator } from "./sla-indicator";

// ── Types ──────────────────────────────────────────────────────────────────

type Section = {
	id: string;
	title: string;
	url: string;
	icon: typeof MessageSquare;
	isActive?: boolean;
};

const sections: Section[] = [
	{ id: "all", title: "All", url: "#all", icon: MessageSquare, isActive: true },
	{ id: "open", title: "Open", url: "#open", icon: Inbox },
	{ id: "mine", title: "Assigned to me", url: "#mine", icon: User },
	{ id: "awaiting", title: "Awaiting reply", url: "#awaiting", icon: Clock },
	{ id: "resolved", title: "Resolved", url: "#resolved", icon: CheckCheck },
	// BORD-349: Closed tab — surface conversations soft-closed via the
	// pin/mute/close menu. Other tabs always exclude closed conversations
	// (see filterConversations below).
	{ id: "closed", title: "Closed", url: "#closed", icon: XCircle },
];

// ── Helpers ────────────────────────────────────────────────────────────────

const filterConversations = (
	conversations: Conversation[],
	sectionId: string,
): Conversation[] => {
	// Closed tab is the ONLY view that surfaces closed conversations.
	// All other tabs exclude them regardless of status.
	const isClosedTab = sectionId === "closed";
	const visible = conversations.filter((c) =>
		isClosedTab ? c.closedAt != null : c.closedAt == null,
	);

	const filtered = (() => {
		switch (sectionId) {
			case "open":
				return visible.filter((c) => c.status === "open");
			case "mine":
				return visible.filter((c) => c.assignmentStatus === "assigned");
			case "awaiting":
				return visible.filter((c) => c.serviceWindowState === "open");
			case "resolved":
				return visible.filter((c) => c.status === "resolved");
			case "closed":
				return visible;
			default:
				return visible;
		}
	})();

	return sortConversationsByInboxPriority(filtered);
};

// ── Inner dual-panel sidebar (uses useSidebar from parent provider) ────────

interface InnerSidebarProps {
	conversations: Conversation[];
	selectedId: string | null;
	onSelect: (id: string) => void;
	unreadOnly: boolean;
	onUnreadToggle: (v: boolean) => void;
	activeSection: string;
	onSectionChange: (id: string) => void;
	searchInputRef?: React.RefObject<HTMLInputElement | null>;
	onSearchSelectConversation?: (id: string) => void;
	conversationLabelsMap?: Record<string, ConversationLabel[]>;
	open: boolean;
	toggleSidebar: () => void;
}

const InnerSidebar = ({
	conversations,
	selectedId,
	onSelect,
	unreadOnly,
	onUnreadToggle,
	activeSection,
	onSectionChange,
	searchInputRef,
	onSearchSelectConversation,
	conversationLabelsMap,
	open,
	toggleSidebar,
}: InnerSidebarProps) => {
	const [query, _setQuery] = useState("");

	const sectionConversations = filterConversations(
		conversations,
		activeSection,
	);
	const filtered = sectionConversations.filter((c) => {
		if (unreadOnly && c.unreadCount === 0) return false;
		if (!query) return true;
		const target = [c.contact.name, c.subject, c.queue, c.contact.phoneNumber]
			.join(" ")
			.toLowerCase();
		return target.includes(query.toLowerCase());
	});

	return (
		<div
			data-slot="inbox-sidebar"
			className={cn(
				"flex h-full shrink-0 flex-row overflow-hidden border-r border-sidebar-border bg-sidebar transition-[width] duration-200 ease-linear",
				open ? "w-[340px]" : "w-12",
			)}
		>
			{/* Left narrow icon-nav */}
			<div className="flex flex-col gap-1 border-r border-sidebar-border/60 p-2 w-12 shrink-0">
				{sections.map((section) => {
					const Icon = section.icon;
					const isActive = section.id === activeSection;
					return (
						<button
							key={section.id}
							type="button"
							title={section.title}
							onClick={() => onSectionChange(section.id)}
							className={cn(
								"flex items-center justify-center rounded-md p-2 transition-colors",
								isActive
									? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400"
									: "text-sidebar-foreground/60 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
							)}
						>
							<Icon className="size-4 shrink-0" />
							<span className="sr-only">{section.title}</span>
						</button>
					);
				})}

				{/* Toggle button */}
				<div className="mt-auto">
					<button
						type="button"
						onClick={toggleSidebar}
						title={open ? "Collapse sidebar" : "Expand sidebar"}
						className={cn(
							"flex items-center justify-center rounded-md p-2 transition-colors",
							"text-sidebar-foreground/60 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
						)}
					>
						<PanelLeftIcon className="size-4 shrink-0" />
						<span className="sr-only">
							{open ? "Collapse sidebar" : "Expand sidebar"}
						</span>
					</button>
				</div>
			</div>

			{/* Right conversation list — visible only when expanded */}
			{open ? (
				<SidebarContent className="flex min-w-0 flex-1 flex-col overflow-hidden !p-0 !gap-0">
					{/* Search — full-text message search */}
					<div className="flex-none p-3 border-b border-sidebar-border/60">
						<div className="flex items-center justify-between gap-2 mb-2">
							<span className="text-sm font-semibold text-sidebar-foreground leading-none">
								{sections.find((s) => s.id === activeSection)?.title ?? "Inbox"}
							</span>
							<button
								type="button"
								onClick={() => onUnreadToggle(!unreadOnly)}
								className={cn(
									"rounded px-1.5 py-0.5 text-[10px] font-medium transition-colors",
									unreadOnly
										? "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/30 dark:text-emerald-400 dark:border-emerald-800"
										: "text-sidebar-foreground/50 hover:text-sidebar-foreground",
								)}
								title={unreadOnly ? "Showing unread only" : "Show unread only"}
							>
								Unread
							</button>
						</div>
						<MessageSearch
							searchInputRef={searchInputRef}
							onSelectConversation={(id) => {
								onSelect(id);
								onSearchSelectConversation?.(id);
							}}
						/>
						<p className="mt-1.5 text-[10px] text-sidebar-foreground/40">
							Press <Kbd className="inline px-0.5 py-0 text-[9px]">?</Kbd> for
							shortcuts
						</p>
					</div>

					{/* Conversation list */}
					<SidebarGroup className="flex-1 min-h-0 overflow-hidden !p-0">
						<SidebarGroupContent className="h-full overflow-y-auto">
							{filtered.length === 0 ? (
								<EmptyState
									icon={MessageSquareIcon}
									title="No conversations yet"
									description="When customers message you, their conversations will appear here."
									action={{ label: "Connect a channel", href: "/setup" }}
									className="px-6 py-12"
								/>
							) : null}
							{filtered.map((conversation) => {
								const isSelected = conversation.id === selectedId;
								const lastMsg =
									conversation.messages[conversation.messages.length - 1];
								const preview = lastMsg?.body ?? conversation.subject;
								const hasUnread = conversation.unreadCount > 0;
								// BORD-349: bell-off icon next to title when muted.
								// BORD-351: keep tooltip text stable (no relative-time) to avoid
								// hydration mismatch on the `title` attribute. An absolute-time
								// tooltip would also work; "Muted" is sufficient for operators.
								const muted = isMutedAt(conversation.mutedUntil);
								const mutedTitle = conversation.mutedUntil
									? conversation.mutedUntil === "infinity"
										? "Muted indefinitely"
										: "Muted"
									: undefined;

								return (
									<button
										key={conversation.id}
										type="button"
										onClick={() => onSelect(conversation.id)}
										data-selected={isSelected}
										data-unread={hasUnread ? "true" : undefined}
										className={cn(
											"group flex h-16 w-full items-center gap-3 rounded-none border-l-2 px-3 text-left transition-colors hover:bg-sidebar-accent/60 data-[selected=true]:bg-sidebar-accent",
											hasUnread
												? "border-l-emerald-500 bg-emerald-50/50 dark:bg-emerald-500/10"
												: "border-l-transparent",
										)}
									>
										<div className="flex min-w-0 flex-1 flex-col gap-0.5">
											<div className="flex min-w-0 items-center gap-1.5">
												<span
													className={cn(
														"truncate text-sm leading-tight",
														hasUnread
															? "font-medium text-sidebar-foreground"
															: "text-sidebar-foreground/80",
													)}
												>
													{conversation.contact.name}
												</span>
												{muted ? (
													<span
														className="shrink-0 text-sidebar-foreground/55"
														title={mutedTitle ?? "Muted"}
														aria-label={mutedTitle ?? "Muted"}
														role="img"
													>
														<BellOff className="size-3" />
													</span>
												) : null}
											</div>
											<span className="line-clamp-1 truncate text-xs text-sidebar-foreground/55">
												{preview}
											</span>
											{conversationLabelsMap?.[conversation.id]?.length ? (
												<div className="flex flex-wrap gap-1 mt-0.5">
													{conversationLabelsMap[conversation.id]
														.slice(0, 3)
														.map((label) => (
															<LabelBadge
																key={label.id}
																label={label}
																size="sm"
															/>
														))}
													{conversationLabelsMap[conversation.id].length > 3 ? (
														<span className="text-[10px] text-muted-foreground">
															+
															{conversationLabelsMap[conversation.id].length -
																3}
														</span>
													) : null}
												</div>
											) : null}
										</div>
										<div className="flex shrink-0 flex-col items-end gap-1">
											<RelativeTime
												value={conversation.lastMessageAt}
												className="text-xs text-sidebar-foreground/45"
											/>
											<SLAIndicator
												slaDeadline={conversation.slaDeadline}
												slaBreached={conversation.slaBreached}
												slaFirstResponseAt={conversation.slaFirstResponseAt}
												size="sm"
											/>
											{hasUnread ? (
												<span
													role="img"
													className="size-1.5 rounded-full bg-emerald-500 dark:bg-emerald-400"
													aria-label={`${conversation.unreadCount} unread`}
												/>
											) : (
												<span className="size-1.5" aria-hidden="true" />
											)}
										</div>
									</button>
								);
							})}
						</SidebarGroupContent>
					</SidebarGroup>
				</SidebarContent>
			) : null}
		</div>
	);
};

// ── Public component ───────────────────────────────────────────────────────

export interface InboxSidebarProps {
	conversations: Conversation[];
	selectedId: string | null;
	onSelect: (id: string) => void;
	unreadOnly: boolean;
	onUnreadToggle: (v: boolean) => void;
	searchInputRef?: React.RefObject<HTMLInputElement | null>;
	onSearchSelectConversation?: (id: string) => void;
	conversationLabelsMap?: Record<string, ConversationLabel[]>;
	children: React.ReactNode;
}

export const InboxSidebar = ({
	conversations,
	selectedId,
	onSelect,
	unreadOnly,
	onUnreadToggle,
	searchInputRef,
	onSearchSelectConversation,
	conversationLabelsMap,
	children,
}: InboxSidebarProps) => {
	const [activeSection, setActiveSection] = useState("all");
	const [open, setOpen] = useState(true);
	const toggleSidebar = () => setOpen((v) => !v);

	return (
		<div className="flex flex-1 min-h-0 w-full overflow-hidden">
			<InnerSidebar
				conversations={conversations}
				selectedId={selectedId}
				onSelect={onSelect}
				unreadOnly={unreadOnly}
				onUnreadToggle={onUnreadToggle}
				activeSection={activeSection}
				onSectionChange={setActiveSection}
				searchInputRef={searchInputRef}
				onSearchSelectConversation={onSearchSelectConversation}
				conversationLabelsMap={conversationLabelsMap}
				open={open}
				toggleSidebar={toggleSidebar}
			/>
			<div className="flex flex-1 flex-col min-w-0 overflow-hidden bg-background">
				{children}
			</div>
		</div>
	);
};
