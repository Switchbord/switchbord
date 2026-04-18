"use client";

import { UserButton } from "@repo/auth/client";
import {
	Avatar,
	AvatarFallback,
} from "@repo/design-system/components/ui/avatar";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@repo/design-system/components/ui/collapsible";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuGroup,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@repo/design-system/components/ui/dropdown-menu";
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
import {
	formatRelativeTime,
	initials,
} from "@repo/design-system/lib/format-time";
import { cn } from "@repo/design-system/lib/utils";
import type { Conversation } from "@repo/domain";
import {
	BookOpenTextIcon,
	CheckCheck,
	CheckIcon,
	ChevronRight,
	ChevronsUpDown,
	Clock,
	ContactRoundIcon,
	FileTextIcon,
	InboxIcon,
	MegaphoneIcon,
	MessageSquare,
	MessageSquareIcon,
	PlayCircleIcon,
	Settings2Icon,
	ShieldEllipsisIcon,
	Sparkles,
	User,
} from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";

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
	{ href: "/settings/getting-started", label: "Getting Started" },
	{ href: "/settings/general", label: "General" },
	{ href: "/settings/channel", label: "Channel" },
	{ href: "/settings/customer-data", label: "Customer Data" },
	{ href: "/settings/billing", label: "Billing" },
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

const ACTIVE_RAIL =
	"relative before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[2px] before:rounded-r before:bg-primary";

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
	const hasUnread = conversation.unreadCount > 0;

	return (
		<SidebarMenuItem>
			<button
				type="button"
				onClick={() => onSelect(conversation.id)}
				data-selected={isSelected}
				className="group flex h-16 w-full items-center gap-3 rounded-md px-3 text-left transition-colors hover:bg-sidebar-accent/60 data-[selected=true]:bg-sidebar-accent"
			>
				<Avatar className="size-8 shrink-0">
					<AvatarFallback className="text-[11px] font-medium">
						{initials(conversation.contact.name)}
					</AvatarFallback>
				</Avatar>
				<div className="flex min-w-0 flex-1 flex-col gap-0.5">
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
					<span className="line-clamp-1 truncate text-xs text-sidebar-foreground/55">
						{preview}
					</span>
				</div>
				<div className="flex shrink-0 flex-col items-end gap-1">
					<time className="text-xs tabular-nums text-sidebar-foreground/45">
						{formatRelativeTime(conversation.lastMessageAt)}
					</time>
					{hasUnread ? (
						<span
							role="img"
							className="size-1.5 rounded-full bg-emerald-500"
							aria-label={`${conversation.unreadCount} unread`}
						/>
					) : (
						<span className="size-1.5" aria-hidden="true" />
					)}
				</div>
			</button>
		</SidebarMenuItem>
	);
}

// ---------------------------------------------------------------------------
// Workspace switcher
// ---------------------------------------------------------------------------

type WorkspaceOption = {
	readonly workspace: {
		readonly id: string;
		readonly slug: string;
		readonly name: string;
	};
	readonly role: string;
};

const normalizeWorkspaceRoleLabel = (role: string) => {
	switch (role) {
		case "owner":
			return "Owner";
		case "admin":
			return "Admin";
		case "billing":
			return "Billing";
		case "user":
			return "User";
		default:
			return role.charAt(0).toUpperCase() + role.slice(1);
	}
};

function WorkspaceSwitcher({
	currentWorkspaceId,
	workspaceName,
	currentRole,
	workspaces,
}: {
	readonly currentWorkspaceId: string;
	readonly workspaceName: string;
	readonly currentRole: string;
	readonly workspaces: readonly WorkspaceOption[];
}) {
	const { state } = useSidebar();
	const router = useRouter();
	const [isSwitchingWorkspace, startSwitchTransition] = useTransition();

	if (state === "collapsed") {
		return null;
	}

	const roleLabel = normalizeWorkspaceRoleLabel(currentRole);

	if (workspaces.length <= 1) {
		return (
			<Link
				href="/settings/general"
				className="group flex flex-col rounded-md border border-border/60 px-3 py-2 transition-colors hover:bg-sidebar-accent/60"
			>
				<span className="truncate text-sm font-medium text-sidebar-foreground">
					{workspaceName}
				</span>
				<span className="text-[11px] text-sidebar-foreground/60">
					{roleLabel}
				</span>
			</Link>
		);
	}

	const handleSwitch = (workspaceId: string) => {
		if (workspaceId === currentWorkspaceId || isSwitchingWorkspace) {
			return;
		}
		startSwitchTransition(() => {
			void fetch("/api/workspaces/switch", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ workspaceId }),
			})
				.then(async (response) => {
					if (!response.ok) {
						const body = (await response.json().catch(() => null)) as {
							error?: string;
						} | null;
						throw new Error(body?.error ?? "workspace_switch_failed");
					}
					router.push("/inbox");
					router.refresh();
				})
				.catch((error) => {
					console.error(
						"[workspace-switcher] Failed to switch workspace",
						error,
					);
				});
		});
	};

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<button
					type="button"
					className="flex w-full items-center justify-between rounded-md border border-border/60 px-3 py-2 text-left transition-colors hover:bg-sidebar-accent/60"
					disabled={isSwitchingWorkspace}
				>
					<span className="min-w-0">
						<span className="block truncate text-sm font-medium text-sidebar-foreground">
							{workspaceName}
						</span>
						<span className="block text-[11px] text-sidebar-foreground/60">
							{isSwitchingWorkspace ? "Switching…" : roleLabel}
						</span>
					</span>
					<ChevronsUpDown className="size-4 text-sidebar-foreground/60" />
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-72">
				<DropdownMenuLabel>Switch workspace</DropdownMenuLabel>
				<DropdownMenuGroup>
					{workspaces.map((membership) => {
						const isActive = membership.workspace.id === currentWorkspaceId;
						return (
							<DropdownMenuItem
								key={membership.workspace.id}
								onSelect={(event) => {
									event.preventDefault();
									handleSwitch(membership.workspace.id);
								}}
							>
								<div className="flex min-w-0 flex-1 items-center gap-2">
									<Avatar className="size-5 shrink-0">
										<AvatarFallback className="text-[10px]">
											{initials(membership.workspace.name)}
										</AvatarFallback>
									</Avatar>
									<div className="min-w-0">
										<p className="truncate text-sm font-medium">
											{membership.workspace.name}
										</p>
										<p className="truncate text-xs text-muted-foreground">
											{normalizeWorkspaceRoleLabel(membership.role)}
										</p>
									</div>
								</div>
								{isActive ? <CheckIcon className="ml-2 size-4" /> : null}
							</DropdownMenuItem>
						);
					})}
				</DropdownMenuGroup>
				<DropdownMenuSeparator />
				<DropdownMenuItem asChild>
					<Link href="/create-workspace">+ Create workspace</Link>
				</DropdownMenuItem>
				<DropdownMenuItem asChild>
					<Link href={"/settings/workspaces" as Route}>Manage workspaces</Link>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

export const OperatorSidebar = ({
	// biome-ignore lint/correctness/noUnusedFunctionParameters: kept for API compatibility
	environmentLabel,
	workspaceName,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: kept for API compatibility
	workspaceSlug,
	workspaceId,
	workspaceRole,
	workspaces = [],
	onboardingComplete = true,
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
	workspaceId: string;
	workspaceRole: string;
	workspaces?: readonly WorkspaceOption[];
	onboardingComplete?: boolean;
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
				<WorkspaceSwitcher
					currentWorkspaceId={workspaceId}
					workspaceName={workspaceName}
					currentRole={workspaceRole}
					workspaces={workspaces}
				/>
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
							{!onboardingComplete && (
								<SidebarMenuItem>
									<SidebarMenuButton
										asChild
										isActive={isActivePath(
											pathname,
											"/settings/getting-started",
										)}
										tooltip="Getting started"
										className={cn(
											isActivePath(pathname, "/settings/getting-started") &&
												ACTIVE_RAIL,
										)}
									>
										<Link href={"/settings/getting-started" as Route}>
											<PlayCircleIcon />
											<span>Getting started</span>
										</Link>
									</SidebarMenuButton>
								</SidebarMenuItem>
							)}
							{mainNav.map(({ href, icon: Icon, label }) => {
								const active = isActivePath(pathname, href);
								return (
									<SidebarMenuItem key={href}>
										<SidebarMenuButton
											asChild
											isActive={active}
											tooltip={label}
											className={cn(active && ACTIVE_RAIL)}
										>
											<Link href={href}>
												<Icon />
												<span>{label}</span>
											</Link>
										</SidebarMenuButton>
									</SidebarMenuItem>
								);
							})}

							<Collapsible
								asChild
								defaultOpen={isActivePath(pathname, "/settings")}
								className="group/collapsible"
							>
								<SidebarMenuItem>
									<CollapsibleTrigger asChild>
										<SidebarMenuButton
											tooltip="Settings"
											isActive={isActivePath(pathname, "/settings")}
											className={cn(
												isActivePath(pathname, "/settings") && ACTIVE_RAIL,
											)}
										>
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
														? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400"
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
