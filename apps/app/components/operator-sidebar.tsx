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
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupContent,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuSub,
	SidebarMenuSubButton,
	SidebarMenuSubItem,
	SidebarSeparator,
	useSidebar,
} from "@repo/design-system/components/ui/sidebar";
import { initials } from "@repo/design-system/lib/format-time";
import { cn } from "@repo/design-system/lib/utils";
import { Kbd, KbdGroup } from "@repo/design-system/components/ui/kbd";
import {
	BookOpenTextIcon,
	BotIcon,
	CheckIcon,
	ChevronRight,
	ChevronsUpDown,
	ContactRoundIcon,
	ExternalLinkIcon,
	FileTextIcon,
	InboxIcon,
	LifeBuoy,
	MegaphoneIcon,
	PlayCircleIcon,
	SearchIcon,
	Settings2Icon,
	ShieldEllipsisIcon,
	Sparkles,
} from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Fragment, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { useCommandPalette } from "./command-palette-provider";
import { LanguageSwitcher } from "./language-switcher";
import { SupportDialog } from "./support-dialog";
import type { Locale } from "@/i18n/routing";

// ---------------------------------------------------------------------------
// Navigation data
// ---------------------------------------------------------------------------

const mainNav = [
	{ href: "/inbox", icon: InboxIcon, labelKey: "sidebar.inbox" },
	{ href: "/contacts", icon: ContactRoundIcon, labelKey: "sidebar.contacts" },
	{ href: "/agents", icon: BotIcon, labelKey: "sidebar.agents" },
	{ href: "/campaigns", icon: MegaphoneIcon, labelKey: "sidebar.campaigns" },
	{ href: "/templates", icon: FileTextIcon, labelKey: "sidebar.templates" },
] as const;

type NavGroup = {
	readonly labelKey: string;
	readonly items: ReadonlyArray<{ href: string; labelKey: string }>;
};

const settingsNavGroups: ReadonlyArray<NavGroup> = [
	{
		labelKey: "sidebar.workspace",
		items: [
			{ href: "/settings/general", labelKey: "sidebar.general" },
			{ href: "/settings/access", labelKey: "sidebar.access" },
			{ href: "/settings/customer-data", labelKey: "sidebar.customerData" },
			{ href: "/settings/billing", labelKey: "sidebar.billing" },
		],
	},
	{
		labelKey: "sidebar.integrations",
		items: [
			{ href: "/settings/integrations/channels", labelKey: "sidebar.channels" },
			{ href: "/settings/integrations/ai", labelKey: "sidebar.aiProviders" },
			{ href: "/settings/integrations/api-keys", labelKey: "sidebar.apiKeys" },
			{ href: "/settings/integrations/developers", labelKey: "sidebar.developers" },
		],
	},
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const isActivePath = (pathname: string, href: string) =>
	pathname === href || pathname.startsWith(`${href}/`);

const ACTIVE_RAIL =
	"relative before:absolute before:left-0 before:top-1.5 before:bottom-1.5 before:w-[2px] before:rounded-r before:bg-primary";

// ---------------------------------------------------------------------------
// Logo — shows wordmark when expanded, icon when collapsed
// ---------------------------------------------------------------------------

function SidebarLogo() {
	const { state } = useSidebar();
	const isCollapsed = state === "collapsed";

	return (
		<Link href="/inbox" className="flex items-center gap-2 px-2 py-2">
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

const useWorkspaceRoleLabel = (role: string) => {
	const t = useTranslations();
	switch (role) {
		case "owner":
			return t("sidebar.owner");
		case "admin":
			return t("sidebar.admin");
		case "billing":
			return t("sidebar.billingRole");
		case "user":
			return t("sidebar.user");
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
	const t = useTranslations();
	const roleLabel = useWorkspaceRoleLabel(currentRole);

	if (state === "collapsed") {
		return null;
	}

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
							{isSwitchingWorkspace ? t("sidebar.switching") : roleLabel}
						</span>
					</span>
					<ChevronsUpDown className="size-4 text-sidebar-foreground/60" />
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" className="w-72">
				<DropdownMenuLabel>{t("sidebar.switchWorkspace")}</DropdownMenuLabel>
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
											{useWorkspaceRoleLabel(membership.role)}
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
					<Link href="/create-workspace">{t("sidebar.createWorkspace")}</Link>
				</DropdownMenuItem>
				<DropdownMenuItem asChild>
					<Link href={"/settings/workspaces" as Route}>{t("sidebar.manageWorkspaces")}</Link>
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

export const OperatorSidebar = ({
	environmentLabel,
	workspaceName,
	workspaceSlug,
	workspaceId,
	workspaceRole,
	workspaces = [],
	onboardingComplete = true,
	onMargaretOpen,
	locale = "en",
}: {
	environmentLabel: string;
	workspaceName: string;
	workspaceSlug: string;
	workspaceId: string;
	workspaceRole: string;
	workspaces?: readonly WorkspaceOption[];
	onboardingComplete?: boolean;
	onMargaretOpen?: () => void;
	locale?: Locale;
}) => {
	const pathname = usePathname();
	const [isSupportOpen, setIsSupportOpen] = useState(false);
	const { open: openCommandPalette } = useCommandPalette();
	const t = useTranslations();

	return (
		<Sidebar collapsible="icon">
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
										tooltip={t("sidebar.gettingStarted")}
										className={cn(
											isActivePath(pathname, "/settings/getting-started") &&
												ACTIVE_RAIL,
										)}
									>
										<Link href={"/settings/getting-started" as Route}>
											<PlayCircleIcon />
											<span>{t("sidebar.gettingStarted")}</span>
										</Link>
									</SidebarMenuButton>
								</SidebarMenuItem>
							)}
							{mainNav.map(({ href, icon: Icon, labelKey }) => {
								const active = isActivePath(pathname, href);
								return (
									<SidebarMenuItem key={href}>
										<SidebarMenuButton
											asChild
											isActive={active}
											tooltip={t(labelKey)}
											className={cn(active && ACTIVE_RAIL)}
										>
											<Link href={href as Route}>
												<Icon />
												<span>{t(labelKey)}</span>
											</Link>
										</SidebarMenuButton>
									</SidebarMenuItem>
								);
							})}

							{/* Operations submenu */}
							<Collapsible
								asChild
								defaultOpen={isActivePath(pathname, "/operations")}
								className="group/collapsible-ops"
							>
								<SidebarMenuItem>
									<CollapsibleTrigger asChild>
										<SidebarMenuButton
											tooltip={t("sidebar.operations")}
											isActive={isActivePath(pathname, "/operations")}
											className={cn(isActivePath(pathname, "/operations") && ACTIVE_RAIL)}
										>
											<ShieldEllipsisIcon />
											<span>{t("sidebar.operations")}</span>
											<ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible-ops:rotate-90" />
										</SidebarMenuButton>
									</CollapsibleTrigger>
									<CollapsibleContent>
										<SidebarMenuSub>
											<SidebarMenuSubItem>
												<SidebarMenuSubButton asChild isActive={isActivePath(pathname, "/operations") && pathname === "/operations"}>
													<Link href={"/operations" as Route}><span>{t("sidebar.dashboard")}</span></Link>
												</SidebarMenuSubButton>
											</SidebarMenuSubItem>
											<SidebarMenuSubItem>
												<SidebarMenuSubButton asChild isActive={isActivePath(pathname, "/operations/usage")}>
													<Link href={"/operations/usage" as Route}><span>{t("sidebar.usage")}</span></Link>
												</SidebarMenuSubButton>
											</SidebarMenuSubItem>
											<SidebarMenuSubItem>
												<SidebarMenuSubButton asChild isActive={isActivePath(pathname, "/operations/agent-runs")}>
													<Link href={"/operations/agent-runs" as Route}><span>{t("sidebar.agentRuns")}</span></Link>
												</SidebarMenuSubButton>
											</SidebarMenuSubItem>
										</SidebarMenuSub>
									</CollapsibleContent>
								</SidebarMenuItem>
							</Collapsible>

							<Collapsible
								asChild
								defaultOpen={isActivePath(pathname, "/settings")}
								className="group/collapsible"
							>
								<SidebarMenuItem>
									<CollapsibleTrigger asChild>
										<SidebarMenuButton
											tooltip={t("sidebar.settings")}
											isActive={isActivePath(pathname, "/settings")}
											className={cn(
												isActivePath(pathname, "/settings") && ACTIVE_RAIL,
											)}
										>
											<Settings2Icon />
											<span>{t("sidebar.settings")}</span>
											<ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
										</SidebarMenuButton>
									</CollapsibleTrigger>
									<CollapsibleContent>
										<SidebarMenuSub>
											{/* Getting Started — standalone at top */}
											<SidebarMenuSubItem>
												<SidebarMenuSubButton asChild isActive={isActivePath(pathname, "/settings/getting-started")}>
													<Link href={"/settings/getting-started" as Route}>
														<span>{t("sidebar.gettingStarted")}</span>
													</Link>
												</SidebarMenuSubButton>
											</SidebarMenuSubItem>

											{settingsNavGroups.map((group) => (
												<Fragment key={group.labelKey}>
													<SidebarMenuSubItem className="pt-2">
														<span className="px-2 text-[10px] font-semibold uppercase tracking-wider text-sidebar-foreground/40">
															{t(group.labelKey)}
														</span>
													</SidebarMenuSubItem>
													{group.items.map(({ href, labelKey }) => (
														<SidebarMenuSubItem key={href}>
															<SidebarMenuSubButton asChild isActive={isActivePath(pathname, href)}>
																<Link href={href as Route}>
																	<span>{t(labelKey)}</span>
																</Link>
															</SidebarMenuSubButton>
														</SidebarMenuSubItem>
													))}
												</Fragment>
											))}
										</SidebarMenuSub>
									</CollapsibleContent>
								</SidebarMenuItem>
							</Collapsible>
						</SidebarMenu>
					</SidebarGroupContent>
				</SidebarGroup>
			</SidebarContent>

			<SidebarSeparator />

			<SidebarFooter>
				<SidebarMenu>
					{onMargaretOpen && (
						<SidebarMenuItem>
							<SidebarMenuButton
								type="button"
								onClick={onMargaretOpen}
								tooltip={`${t("sidebar.margaret")} — AI Assistant`}
							>
								<Sparkles />
								<span>{t("sidebar.margaret")}</span>
							</SidebarMenuButton>
						</SidebarMenuItem>
					)}
					<SidebarMenuItem>
						<SidebarMenuButton
							type="button"
							onClick={() => setIsSupportOpen(true)}
							tooltip={t("sidebar.talkToUs")}
						>
							<LifeBuoy />
							<span>{t("sidebar.talkToUs")}</span>
						</SidebarMenuButton>
					</SidebarMenuItem>
					<SidebarMenuItem>
						<SidebarMenuButton asChild tooltip={t("sidebar.docs")}>
							<a
								href="https://docs.switchbord.ai"
								rel="noreferrer"
								target="_blank"
							>
								<BookOpenTextIcon />
								<span>{t("sidebar.docs")}</span>
								<ExternalLinkIcon className="ml-auto size-3 text-sidebar-foreground/50" />
							</a>
						</SidebarMenuButton>
					</SidebarMenuItem>
					<SidebarMenuItem>
						<SidebarMenuButton
							type="button"
							onClick={openCommandPalette}
							tooltip={t("sidebar.commandPalette")}
						>
							<SearchIcon />
							<span>{t("sidebar.search")}</span>
							<KbdGroup className="ml-auto">
								<Kbd>⌘</Kbd>
								<Kbd>K</Kbd>
							</KbdGroup>
						</SidebarMenuButton>
					</SidebarMenuItem>
					<SidebarMenuItem>
						<div className="flex w-full items-center px-2 py-1.5">
							<UserButton />
						</div>
					</SidebarMenuItem>
					{/* Language switcher */}
					<SidebarMenuItem>
						<LanguageSwitcher currentLocale={locale} />
					</SidebarMenuItem>
				</SidebarMenu>
			</SidebarFooter>
			<SupportDialog
				open={isSupportOpen}
				onOpenChange={setIsSupportOpen}
				workspaceSlug={workspaceSlug}
			/>
		</Sidebar>
	);
};
