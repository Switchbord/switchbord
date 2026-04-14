"use client";

import { Button } from "@repo/design-system/components/ui/button";
import {
	Sidebar,
	SidebarContent,
	SidebarGroup,
	SidebarGroupContent,
	SidebarInput,
	SidebarInset,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarProvider,
	useSidebar,
} from "@repo/design-system/components/ui/sidebar";
import { cn } from "@repo/design-system/lib/utils";
import type { Conversation } from "@repo/domain";
import {
	CheckCheck,
	Clock,
	Inbox,
	MessageSquare,
	MessageSquareIcon,
	User,
} from "lucide-react";
import Link from "next/link";
import { useState } from "react";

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
];

// ── Helpers ────────────────────────────────────────────────────────────────

const formatRelativeTime = (isoString: string): string => {
	const now = Date.now();
	const ts = new Date(isoString).getTime();
	if (Number.isNaN(ts)) return "";
	const diffMs = now - ts;
	const diffMin = Math.floor(diffMs / 60_000);
	if (diffMin < 1) return "now";
	if (diffMin < 60) return `${diffMin}m`;
	const diffHrs = Math.floor(diffMin / 60);
	if (diffHrs < 24) return `${diffHrs}h`;
	const diffDays = Math.floor(diffHrs / 24);
	if (diffDays === 1) return "Yesterday";
	return `${diffDays}d`;
};

const filterConversations = (
	conversations: Conversation[],
	sectionId: string,
): Conversation[] => {
	switch (sectionId) {
		case "open":
			return conversations.filter((c) => c.status === "open");
		case "mine":
			return conversations.filter((c) => c.assignmentStatus === "assigned");
		case "awaiting":
			return conversations.filter((c) => c.serviceWindowState === "open");
		case "resolved":
			return conversations.filter((c) => c.status === "resolved");
		default:
			return conversations;
	}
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
}

const InnerSidebar = ({
	conversations,
	selectedId,
	onSelect,
	unreadOnly,
	onUnreadToggle,
	activeSection,
	onSectionChange,
}: InnerSidebarProps) => {
	const { open } = useSidebar();
	const [query, setQuery] = useState("");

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
		<Sidebar
			collapsible="none"
			className="dark !w-[--sidebar-width] flex-row overflow-hidden border-r border-sidebar-border bg-sidebar"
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
									? "bg-sidebar-accent text-sidebar-accent-foreground"
									: "text-sidebar-foreground/60 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
							)}
						>
							<Icon className="size-4 shrink-0" />
							<span className="sr-only">{section.title}</span>
						</button>
					);
				})}
			</div>

			{/* Right conversation list — visible only when expanded */}
			{open ? (
				<SidebarContent className="flex flex-col min-w-0 flex-1 overflow-hidden">
					{/* Search */}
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
										? "bg-sidebar-primary text-sidebar-primary-foreground"
										: "text-sidebar-foreground/50 hover:text-sidebar-foreground",
								)}
								title={unreadOnly ? "Showing unread only" : "Show unread only"}
							>
								Unread
							</button>
						</div>
						<SidebarInput
							placeholder="Search conversations…"
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							className="h-8 text-xs"
						/>
					</div>

					{/* Conversation list */}
					<SidebarGroup className="flex-1 overflow-hidden p-0">
						<SidebarGroupContent className="h-full overflow-y-auto">
							<SidebarMenu className="gap-0">
								{filtered.length === 0 ? (
									<div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-12 text-center">
										<div className="rounded-full bg-emerald-50 p-4 dark:bg-emerald-950/30">
											<MessageSquareIcon className="size-8 text-emerald-600" />
										</div>
										<div className="space-y-1">
											<h3 className="text-sm font-semibold">
												No conversations yet
											</h3>
											<p className="text-xs text-muted-foreground max-w-[200px]">
												When customers message you, their conversations will
												appear here.
											</p>
										</div>
										<Button asChild size="sm" variant="outline">
											<Link href="/setup">Connect a channel</Link>
										</Button>
									</div>
								) : null}
								{filtered.map((conversation) => {
									const isSelected = conversation.id === selectedId;
									const lastMsg =
										conversation.messages[conversation.messages.length - 1];
									const preview = lastMsg?.body ?? conversation.subject;
									const isOpen = conversation.status === "open";

									return (
										<SidebarMenuItem key={conversation.id}>
											<SidebarMenuButton
												asChild
												isActive={isSelected}
												className="h-auto px-3 py-3 items-start rounded-none border-b border-sidebar-border/40 last:border-b-0 hover:bg-sidebar-accent transition-colors"
											>
												<button
													type="button"
													onClick={() => onSelect(conversation.id)}
													className="flex flex-col w-full text-left gap-1"
												>
													<div className="flex items-center justify-between gap-2 w-full">
														<div className="flex items-center gap-1.5 min-w-0">
															<span
																className="inline-flex size-4 items-center justify-center rounded-sm bg-[#25D366] text-white text-[9px] font-bold shrink-0"
																role="img"
																aria-label="WhatsApp"
															>
																W
															</span>
															<span
																className={cn(
																	"truncate text-sm leading-none",
																	isOpen
																		? "font-medium text-sidebar-foreground"
																		: "text-sidebar-foreground/80",
																)}
															>
																{conversation.contact.name}
															</span>
														</div>
														<div className="flex items-center gap-1.5 shrink-0">
															<span className="text-[10px] text-sidebar-foreground/40">
																{formatRelativeTime(conversation.lastMessageAt)}
															</span>
															{isOpen ? (
																<span
																	className="size-2 rounded-full bg-emerald-500 shrink-0"
																	role="img"
																	aria-label="Unread"
																/>
															) : null}
														</div>
													</div>
													<span className="line-clamp-2 text-xs text-sidebar-foreground/50 leading-relaxed">
														{preview}
													</span>
												</button>
											</SidebarMenuButton>
										</SidebarMenuItem>
									);
								})}
							</SidebarMenu>
						</SidebarGroupContent>
					</SidebarGroup>
				</SidebarContent>
			) : null}
		</Sidebar>
	);
};

// ── Public component ───────────────────────────────────────────────────────

export interface InboxSidebarProps {
	conversations: Conversation[];
	selectedId: string | null;
	onSelect: (id: string) => void;
	unreadOnly: boolean;
	onUnreadToggle: (v: boolean) => void;
	children: React.ReactNode;
}

export const InboxSidebar = ({
	conversations,
	selectedId,
	onSelect,
	unreadOnly,
	onUnreadToggle,
	children,
}: InboxSidebarProps) => {
	const [activeSection, setActiveSection] = useState("all");

	return (
		<SidebarProvider
			style={{ "--sidebar-width": "320px" } as React.CSSProperties}
			defaultOpen
			className="flex h-full min-h-0 w-full"
		>
			<InnerSidebar
				conversations={conversations}
				selectedId={selectedId}
				onSelect={onSelect}
				unreadOnly={unreadOnly}
				onUnreadToggle={onUnreadToggle}
				activeSection={activeSection}
				onSectionChange={setActiveSection}
			/>
			<SidebarInset className="flex flex-1 flex-col min-w-0 overflow-hidden bg-background">
				{children}
			</SidebarInset>
		</SidebarProvider>
	);
};
