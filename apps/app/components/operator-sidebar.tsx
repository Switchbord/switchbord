"use client";

import { UserButton } from "@repo/auth/client";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@repo/design-system/components/ui/collapsible";
import { Label } from "@repo/design-system/components/ui/label";
import { Separator } from "@repo/design-system/components/ui/separator";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarInput,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuSub,
	SidebarMenuSubButton,
	SidebarMenuSubItem,
	useSidebar,
} from "@repo/design-system/components/ui/sidebar";
import { Switch } from "@repo/design-system/components/ui/switch";
import { cn } from "@repo/design-system/lib/utils";
import type { Conversation } from "@repo/domain";
import {
	BookOpenTextIcon,
	CheckCheck,
	ChevronRight,
	Clock,
	ContactRoundIcon,
	FileTextIcon,
	InboxIcon,
	MegaphoneIcon,
	MessageSquare,
	MessageSquareIcon,
	Settings2Icon,
	ShieldEllipsisIcon,
	Sparkles,
	User,
} from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useMemo, useState } from "react";

// ---------------------------------------------------------------------------
// Navigation data
// ---------------------------------------------------------------------------

const mainNav = [
	{ href: "/inbox", icon: InboxIcon, label: "Inbox" },
	{ href: "/contacts", icon: ContactRoundIcon, label: "Contacts" },
	{ href: "/campaigns", icon: MegaphoneIcon, label: "Campaigns" },
	{ href: "/templates", icon: FileTextIcon, label: "Templates" },
	{ href: "/operations", icon: ShieldEllipsisIcon, label: "Operations" },
] as const;

const settingsNav: ReadonlyArray<{ href: string; label: string }> = [
	{ href: "/settings/general", label: "General" },
	{ href: "/settings/channel", label: "Channel" },
	{ href: "/settings/customer-data", label: "Customer Data" },
	{ href: "/settings/billing", label: "Billing" },
	{ href: "/settings/providers", label: "Providers" },
	{ href: "/settings/developers", label: "Developers" },
	{ href: "/settings/api-keys", label: "API Keys" },
	{ href: "/settings/access", label: "Access" },
	{ href: "/settings/usage", label: "Usage" },
	{ href: "/settings/ai-providers", label: "AI Providers" },
];

// ---------------------------------------------------------------------------
// Section filter data
// ---------------------------------------------------------------------------

type Section = {
	id: string;
	title: string;
	icon: typeof MessageSquare;
};

const sections: Section[] = [
	{ id: "all", title: "All", icon: MessageSquare },
	{ id: "open", title: "Open", icon: InboxIcon },
	{ id: "mine", title: "Mine", icon: User },
	{ id: "awaiting", title: "Awaiting", icon: Clock },
	{ id: "resolved", title: "Resolved", icon: CheckCheck },
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const isActivePath = (pathname: string, href: string) =>
	pathname === href || pathname.startsWith(`${href}/`);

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

// ---------------------------------------------------------------------------
// Logo — shows wordmark when expanded, icon when collapsed
// ---------------------------------------------------------------------------

function SidebarLogo() {
	const { state } = useSidebar();
	const isCollapsed = state === "collapsed";

	return (
		<Link href="/inbox" className="flex items-center gap-2 px-2 py-1">
			{isCollapsed ? (
				<Image
					src="/switchbord_icon_transparent.png"
					alt="Switchbord"
					width={24}
					height={24}
					className="shrink-0"
				/>
			) : (
				<Image
					src="/switchbord_wordmark_transparent.png"
					alt="Switchbord"
					width={140}
					height={40}
					className="shrink-0"
				/>
			)}
		</Link>
	);
}

// ---------------------------------------------------------------------------
// Conversation preview item
// ---------------------------------------------------------------------------

function ConversationPreviewItem({
	conversation,
	isSelected,
	onSelect,
}: {
	conversation: Conversation;
	isSelected: boolean;
	onSelect: (id: string) => void;
}) {
	const lastMsg = conversation.messages[conversation.messages.length - 1];
	const preview = lastMsg?.body ?? conversation.subject;
	const isOpen = conversation.status === "open";

	return (
		<SidebarMenuItem>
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
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

export const OperatorSidebar = ({
	// biome-ignore lint/correctness/noUnusedFunctionParameters: kept for API compatibility
	environmentLabel,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: kept for API compatibility
	workspaceName,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: kept for API compatibility
	workspaceSlug,
	onMargaretOpen,
	conversations,
	selectedConversationId,
	onConversationSelect,
	unreadOnly,
	onUnreadToggle,
}: {
	environmentLabel: string;
	workspaceName: string;
	workspaceSlug: string;
	onMargaretOpen?: () => void;
	conversations?: Conversation[];
	selectedConversationId?: string | null;
	onConversationSelect?: (id: string) => void;
	unreadOnly?: boolean;
	onUnreadToggle?: (v: boolean) => void;
}) => {
	const pathname = usePathname();
	const { state } = useSidebar();
	const isCollapsed = state === "collapsed";
	const isInboxPage = pathname.startsWith("/inbox");
	const isExpanded = !isCollapsed;

	const [searchQuery, setSearchQuery] = useState("");
	const [activeSection, setActiveSection] = useState("all");

	// Compute filtered conversations for the inbox
	const filteredConversations = useMemo(() => {
		if (!conversations) return [];
		const sectionFiltered = filterConversations(conversations, activeSection);
		return sectionFiltered.filter((c) => {
			if (unreadOnly && c.unreadCount === 0) return false;
			if (!searchQuery) return true;
			const target = [c.contact.name, c.subject, c.queue, c.contact.phoneNumber]
				.join(" ")
				.toLowerCase();
			return target.includes(searchQuery.toLowerCase());
		});
	}, [conversations, activeSection, unreadOnly, searchQuery]);

	// Dynamic sidebar width based on route
	const sidebarStyle = isInboxPage
		? ({ "--sidebar-width": "350px" } as React.CSSProperties)
		: undefined;

	return (
		<Sidebar collapsible="icon" style={sidebarStyle}>
			<SidebarHeader className="px-2 py-3">
				<SidebarLogo />
			</SidebarHeader>

			<SidebarContent>
				{/* Search — only on inbox when expanded */}
				{isInboxPage && isExpanded && (
					<SidebarGroup>
						<SidebarGroupContent>
							<SidebarInput
								placeholder="Search conversations…"
								value={searchQuery}
								onChange={(e) => setSearchQuery(e.target.value)}
								className="h-8 text-xs"
							/>
						</SidebarGroupContent>
					</SidebarGroup>
				)}

				{/* Main nav items (flat) */}
				<SidebarGroup>
					<SidebarGroupContent>
						<SidebarMenu>
							{mainNav.map(({ href, icon: Icon, label }) => (
								<SidebarMenuItem key={href}>
									<SidebarMenuButton
										asChild
										isActive={isActivePath(pathname, href)}
										tooltip={label}
									>
										<Link href={href}>
											<Icon />
											<span>{label}</span>
										</Link>
									</SidebarMenuButton>
								</SidebarMenuItem>
							))}

							<Collapsible
								asChild
								defaultOpen={isActivePath(pathname, "/settings")}
								className="group/collapsible"
							>
								<SidebarMenuItem>
									<CollapsibleTrigger asChild>
										<SidebarMenuButton tooltip="Settings">
											<Settings2Icon />
											<span>Settings</span>
											<ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
										</SidebarMenuButton>
									</CollapsibleTrigger>
									<CollapsibleContent>
										<SidebarMenuSub>
											{settingsNav.map(({ href, label }) => (
												<SidebarMenuSubItem key={href}>
													<SidebarMenuSubButton
														asChild
														isActive={isActivePath(pathname, href)}
													>
														<Link href={href as Route}>
															<span>{label}</span>
														</Link>
													</SidebarMenuSubButton>
												</SidebarMenuSubItem>
											))}
										</SidebarMenuSub>
									</CollapsibleContent>
								</SidebarMenuItem>
							</Collapsible>
						</SidebarMenu>
					</SidebarGroupContent>
				</SidebarGroup>

				{/* Conversation list — only when on /inbox route and expanded */}
				{isInboxPage && isExpanded && conversations && onConversationSelect && (
					<>
						<Separator />
						<SidebarGroup className="flex-1 overflow-hidden">
							<SidebarGroupLabel className="flex items-center justify-between">
								<span>Conversations</span>
								{onUnreadToggle && (
									<div className="flex items-center gap-2">
										<Label
											htmlFor="unread-toggle"
											className="text-xs text-sidebar-foreground/60 cursor-pointer"
										>
											Unread
										</Label>
										<Switch
											id="unread-toggle"
											checked={unreadOnly ?? false}
											onCheckedChange={onUnreadToggle}
											className="scale-75"
										/>
									</div>
								)}
							</SidebarGroupLabel>
							<SidebarGroupContent>
								{/* Section filter tabs */}
								<div className="flex gap-1 px-2 mb-2">
									{sections.map((section) => {
										const Icon = section.icon;
										const isActive = section.id === activeSection;
										return (
											<button
												key={section.id}
												type="button"
												title={section.title}
												onClick={() => setActiveSection(section.id)}
												className={cn(
													"inline-flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-medium transition-colors",
													isActive
														? "bg-sidebar-accent text-sidebar-accent-foreground"
														: "text-sidebar-foreground/50 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
												)}
											>
												<Icon className="size-3 shrink-0" />
												<span>{section.title}</span>
											</button>
										);
									})}
								</div>

								{/* Conversation preview items */}
								<SidebarMenu className="gap-0">
									{filteredConversations.length === 0 ? (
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
										</div>
									) : null}
									{filteredConversations.map((conversation) => (
										<ConversationPreviewItem
											key={conversation.id}
											conversation={conversation}
											isSelected={conversation.id === selectedConversationId}
											onSelect={onConversationSelect}
										/>
									))}
								</SidebarMenu>
							</SidebarGroupContent>
						</SidebarGroup>
					</>
				)}
			</SidebarContent>

			<SidebarFooter>
				<SidebarMenu>
					{onMargaretOpen && (
						<SidebarMenuItem>
							<SidebarMenuButton
								type="button"
								onClick={onMargaretOpen}
								tooltip="Margaret — AI Assistant"
							>
								<Sparkles />
								<span>Margaret</span>
							</SidebarMenuButton>
						</SidebarMenuItem>
					)}
					<SidebarMenuItem>
						<SidebarMenuButton asChild tooltip="Docs">
							<a
								href="https://docs.switchbord.ai"
								rel="noreferrer"
								target="_blank"
							>
								<BookOpenTextIcon />
								<span>Docs</span>
							</a>
						</SidebarMenuButton>
					</SidebarMenuItem>
				</SidebarMenu>
				<UserButton />
			</SidebarFooter>
		</Sidebar>
	);
};
