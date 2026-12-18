"use client";

import { UserButton } from "@repo/auth/client";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@repo/design-system/components/ui/collapsible";
import { Kbd, KbdGroup } from "@repo/design-system/components/ui/kbd";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupContent,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuAction,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuSub,
	SidebarMenuSubButton,
	SidebarMenuSubItem,
	useSidebar,
} from "@repo/design-system/components/ui/sidebar";
import { cn } from "@repo/design-system/lib/utils";
import type { WorkspaceMemberRole } from "@repo/domain";
import {
	BookOpenTextIcon,
	BotIcon,
	ChevronRight,
	ContactRoundIcon,
	ExternalLinkIcon,
	FileTextIcon,
	InboxIcon,
	LifeBuoy,
	LineChartIcon,
	MegaphoneIcon,
	PlayCircleIcon,
	RouteIcon,
	SearchIcon,
	Settings2Icon,
	ShieldEllipsisIcon,
	Sparkles,
	WorkflowIcon,
} from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { Fragment, type KeyboardEvent, useState } from "react";
import type { Locale } from "@/i18n/routing";
import { resetPostHogUser } from "@/lib/posthog";
import type { WorkspaceInfo } from "@/lib/workspace-context";
import {
	hasAnyWorkspaceFeatureAccess,
	hasWorkspaceFeatureAccess,
	type WorkspaceFeature,
} from "@/lib/workspace-role-access";
import { version as appVersion } from "../../../package.json";
import { useCommandPalette } from "./command-palette-provider";
import { SupportDialog } from "./support-dialog";
import { WorkspaceSwitcher } from "./workspace-switcher";

// ---------------------------------------------------------------------------
// Navigation data
// ---------------------------------------------------------------------------

type MainNavChild = {
	readonly href: string;
	readonly labelKey: string;
	readonly requiredFeature?: WorkspaceFeature;
};
type MainNavItem = {
	readonly href: string;
	readonly icon: typeof InboxIcon;
	readonly labelKey: string;
	readonly requiredFeature?: WorkspaceFeature;
	/** Give the submenu its own trigger, leaving the main row as a link. */
	readonly submenuLabelKey?: string;
	readonly children?: ReadonlyArray<MainNavChild>;
};

const CAMPAIGNS_HREF = "/campaigns";

const mainNav: ReadonlyArray<MainNavItem> = [
	{ href: "/inbox", icon: InboxIcon, labelKey: "sidebar.inbox" },
	{ href: "/contacts", icon: ContactRoundIcon, labelKey: "sidebar.contacts" },
	{ href: "/agents", icon: BotIcon, labelKey: "sidebar.agents" },
	{ href: "/workflows", icon: WorkflowIcon, labelKey: "sidebar.workflows" },
	{
		href: "/journeys",
		icon: RouteIcon,
		labelKey: "sidebar.journeys",
		children: [
			{ href: "/journeys", labelKey: "sidebar.journeysAll" },
			{ href: "/journeys/flows", labelKey: "sidebar.flows" },
		],
	},
	{
		href: CAMPAIGNS_HREF,
		icon: MegaphoneIcon,
		labelKey: "sidebar.campaigns",
		submenuLabelKey: "campaignsNavigation.submenu",
		children: [
			{
				href: "/campaigns/performance",
				labelKey: "sidebar.campaignsPerformance",
			},
			{ href: "/campaigns/compare", labelKey: "sidebar.campaignsCompare" },
		],
	},
	{
		href: "/templates",
		icon: FileTextIcon,
		labelKey: "sidebar.templates",
		requiredFeature: "templateManagement",
		children: [
			{ href: "/templates", labelKey: "sidebar.templatesAll" },
			{
				href: "/templates/organization",
				labelKey: "sidebar.templatesOrganize",
			},
			{ href: "/templates/studio", labelKey: "sidebar.templateStudio" },
		],
	},
];

type NavGroup = {
	readonly labelKey: string;
	readonly items: ReadonlyArray<{
		readonly href: string;
		readonly labelKey: string;
		readonly requiredFeature?: WorkspaceFeature;
	}>;
};

const settingsNavGroups: ReadonlyArray<NavGroup> = [
	{
		labelKey: "sidebar.workspace",
		items: [
			{
				href: "/settings/general",
				labelKey: "sidebar.general",
				requiredFeature: "workspaceSettings",
			},
			{
				href: "/settings/access",
				labelKey: "sidebar.access",
				requiredFeature: "accessManagement",
			},
			{
				href: "/settings/customer-data",
				labelKey: "sidebar.customerData",
				requiredFeature: "customerData",
			},
			{
				href: "/settings/billing",
				labelKey: "sidebar.billing",
				requiredFeature: "billing",
			},
		],
	},
	{
		labelKey: "sidebar.integrations",
		items: [
			{
				href: "/settings/integrations/channels",
				labelKey: "sidebar.channels",
				requiredFeature: "channelConfig",
			},
			{
				href: "/settings/integrations/ai",
				labelKey: "sidebar.aiProviders",
				requiredFeature: "aiProviderConfig",
			},
			{
				href: "/settings/integrations/api-keys",
				labelKey: "sidebar.apiKeys",
				requiredFeature: "apiKeys",
			},
			{
				href: "/settings/integrations/webhooks",
				labelKey: "sidebar.webhooksApi",
				requiredFeature: "developerConfig",
			},
			{
				href: "/settings/integrations/developers",
				labelKey: "sidebar.developers",
				requiredFeature: "developerConfig",
			},
		],
	},
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const isActivePath = (pathname: string, href: string) =>
	pathname === href || pathname.startsWith(`${href}/`);

const isSubItemActive = (
	pathname: string,
	href: string,
	parentHref: string,
) => {
	if (href === parentHref) {
		return pathname === href;
	}
	return isActivePath(pathname, href);
};

const ACTIVE_NAV_ITEM = "operator-sidebar-active";

// The inbox window shortcut cancels Enter to open a conversation. Keep the
// native link/button activation in this row without swallowing other keys.
const keepCampaignsEnterLocal = (event: KeyboardEvent<HTMLLIElement>) => {
	if (event.key === "Enter") event.stopPropagation();
};

// ---------------------------------------------------------------------------
// Logo — shows wordmark when expanded, icon when collapsed
// ---------------------------------------------------------------------------

function SidebarLogo({
	environmentLabel,
}: {
	readonly environmentLabel: string;
}) {
	const { state } = useSidebar();
	const isCollapsed = state === "collapsed";

	return (
		// h-14 (56px) so the logo band occupies exactly the same vertical band
		// as the app-shell sticky header (h-14), and border-b border-border/70 so
		// the header's horizontal rule visually continues across the rail.
		<div className="flex h-14 shrink-0 items-center gap-2 border-b border-border/70 px-2 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0">
			<Link
				href="/inbox"
				className={cn(
					"flex min-w-0 items-center rounded-lg outline-none transition-opacity hover:opacity-90 focus-visible:ring-2 focus-visible:ring-sidebar-ring",
					isCollapsed ? "size-11 justify-center overflow-visible" : "flex-1",
				)}
			>
				{isCollapsed ? (
					<Image
						src="/switchbord_icon_transparent.png"
						alt="Switchbord"
						width={36}
						height={36}
						className="h-9 w-9 max-w-none shrink-0 object-contain"
					/>
				) : (
					<Image
						src="/switchbord_wordmark_transparent.png"
						alt="Switchbord"
						width={193}
						height={55}
						className="h-[36.8px] w-auto shrink-0 object-contain"
					/>
				)}
			</Link>
			<div className="group-data-[collapsible=icon]:hidden flex shrink-0 items-center gap-1.5">
				<span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-medium uppercase tracking-[0.16em] text-emerald-700">
					Beta
				</span>
				{environmentLabel !== "Production" ? (
					<span className="rounded-full border border-sidebar-border bg-background/70 px-1.5 py-0.5 text-[10px] font-medium text-sidebar-foreground/60">
						{environmentLabel}
					</span>
				) : null}
			</div>
		</div>
	);
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

export const OperatorSidebar = ({
	environmentLabel,

	currentWorkspace,
	workspaces = [],
	showGettingStarted = false,
	onMargaretOpen,
	onMargaretPrefetch,
	locale: _locale = "en",
	userDisplayName,
	userEmail,
	buildVersion,
}: {
	environmentLabel: string;
	currentWorkspace: WorkspaceInfo;
	workspaces?: readonly WorkspaceInfo[];
	showGettingStarted?: boolean;
	onMargaretOpen?: () => void;
	/** Called on pointer-enter or focus of the Margaret button. */
	onMargaretPrefetch?: () => void;
	locale?: Locale;
	userDisplayName?: string;
	userEmail?: string | null;
	buildVersion?: string;
}) => {
	const pathname = usePathname();
	const [isSupportOpen, setIsSupportOpen] = useState(false);
	const [openNavGroups, setOpenNavGroups] = useState<Record<string, boolean>>(
		{},
	);
	const [isOperationsOpen, setIsOperationsOpen] = useState(false);
	const [isSettingsOpen, setIsSettingsOpen] = useState(false);
	const {
		isMobile,
		setOpen,
		setOpenMobile,
		state: sidebarState,
	} = useSidebar();
	const { open: openCommandPalette } = useCommandPalette();
	const t = useTranslations();
	const currentRole = currentWorkspace.role as WorkspaceMemberRole;
	const visibleMainNav = mainNav.filter((item) =>
		item.requiredFeature
			? hasWorkspaceFeatureAccess(currentRole, item.requiredFeature)
			: true,
	);
	const canSeeInsights = hasWorkspaceFeatureAccess(currentRole, "operations");
	const canSeeOperations = hasWorkspaceFeatureAccess(currentRole, "operations");
	const visibleSettingsGroups = settingsNavGroups
		.map((group) => ({
			...group,
			items: group.items.filter((item) =>
				item.requiredFeature
					? hasWorkspaceFeatureAccess(currentRole, item.requiredFeature)
					: true,
			),
		}))
		.filter((group) => group.items.length > 0);
	const canSeeSettings = hasAnyWorkspaceFeatureAccess(currentRole, [
		"workspaceSettings",
		"channelConfig",
		"templateManagement",
		"aiProviderConfig",
		"developerConfig",
		"apiKeys",
		"customerData",
		"billing",
		"accessManagement",
	]);
	const showGettingStartedItem = showGettingStarted;
	const showInsightsItem = canSeeInsights;
	const operationSubItems = [
		{ href: "/operations", label: t("sidebar.dashboard") },
		{ href: "/operations/usage", label: t("sidebar.usage") },
		{ href: "/operations/agent-runs", label: t("sidebar.agentRuns") },
	];
	const showOperationsItem = canSeeOperations;
	const operationsOpen =
		isOperationsOpen || isActivePath(pathname, "/operations");
	const showSettingsItem =
		canSeeSettings &&
		(visibleSettingsGroups.length > 0 || showGettingStartedItem);
	const settingsOpen = isSettingsOpen || isActivePath(pathname, "/settings");
	const expandCollapsedSidebar = () => {
		if (isMobile) {
			setOpenMobile(true);
			return;
		}
		if (sidebarState === "collapsed") setOpen(true);
	};

	return (
		<Sidebar
			className="operator-sidebar-shell"
			collapsible="icon"
			variant="inset"
		>
			{/*
				p-0 removes the default SidebarHeader p-2 so the logo band starts at
				y=0 and its h-14 exactly matches the app-shell header's 56px band —
				the border-b on the logo band then lines up with the header's
				border-b. The former py-3/gap-3 spacing moves onto the wrapper
				around the workspace switcher below the band.
			*/}
			<SidebarHeader className="gap-0 p-0">
				<SidebarLogo environmentLabel={environmentLabel} />
				<div className="flex flex-col px-2 py-3">
					<WorkspaceSwitcher
						currentWorkspace={currentWorkspace}
						workspaces={workspaces}
					/>
				</div>
			</SidebarHeader>

			{/*
				px-0 (was px-1): SidebarGroup below adds p-2 (8px), so nav icon
				buttons now start at 0+8 = 8px from the rail's left edge — matching
				the conversations-pane icon rail (w-12 p-2 ⇒ icons at x=8). The old
				px-1 put them at 4+8 = 12px. Padding stays symmetric, so collapsed
				(icon) mode centering is unaffected.
			*/}
			<SidebarContent
				className="px-0 pb-2"
				onClickCapture={expandCollapsedSidebar}
			>
				{/* Main nav items (flat) */}
				<SidebarGroup>
					<SidebarGroupContent>
						<SidebarMenu>
							{showGettingStartedItem && (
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
												ACTIVE_NAV_ITEM,
										)}
									>
										<Link href={"/settings/getting-started" as Route}>
											<PlayCircleIcon />
											<span>{t("sidebar.gettingStarted")}</span>
										</Link>
									</SidebarMenuButton>
								</SidebarMenuItem>
							)}
							{visibleMainNav.map(
								({ href, icon: Icon, labelKey, children, submenuLabelKey }) => {
									const active = isActivePath(pathname, href);
									const onNavigate =
										isMobile && submenuLabelKey
											? () => setOpenMobile(false)
											: undefined;
									const link = (
										<SidebarMenuButton
											asChild
											isActive={active}
											tooltip={t(labelKey)}
											className={cn(active && ACTIVE_NAV_ITEM)}
										>
											<Link
												href={href as Route}
												aria-current={
													submenuLabelKey && pathname === href
														? "page"
														: undefined
												}
												onNavigate={onNavigate}
											>
												<Icon />
												<span>{t(labelKey)}</span>
											</Link>
										</SidebarMenuButton>
									);
									if (!children || children.length === 0) {
										return <SidebarMenuItem key={href}>{link}</SidebarMenuItem>;
									}
									const defaultOpen =
										active && (!submenuLabelKey || pathname !== href);
									return (
										<Collapsible
											key={href}
											asChild
											open={openNavGroups[href] ?? defaultOpen}
											onOpenChange={(open) =>
												setOpenNavGroups((current) => ({
													...current,
													[href]: open,
												}))
											}
											className="group/collapsible-nav"
										>
											<SidebarMenuItem
												onKeyDown={
													href === CAMPAIGNS_HREF
														? keepCampaignsEnterLocal
														: undefined
												}
											>
												{submenuLabelKey ? (
													<>
														{link}
														<CollapsibleTrigger asChild>
															<SidebarMenuAction
																aria-label={t(submenuLabelKey)}
																className="right-0 size-8 after:hidden peer-data-[size=default]/menu-button:top-0"
															>
																<ChevronRight className="transition-transform duration-200 group-data-[state=open]/collapsible-nav:rotate-90" />
															</SidebarMenuAction>
														</CollapsibleTrigger>
													</>
												) : (
													<CollapsibleTrigger asChild>
														<SidebarMenuButton
															tooltip={t(labelKey)}
															isActive={active}
															className={cn(active && ACTIVE_NAV_ITEM)}
														>
															<Icon />
															<span>{t(labelKey)}</span>
															<ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible-nav:rotate-90" />
														</SidebarMenuButton>
													</CollapsibleTrigger>
												)}
												<CollapsibleContent>
													<SidebarMenuSub>
														{children.map((child) => (
															<SidebarMenuSubItem key={child.href}>
																<SidebarMenuSubButton
																	asChild
																	isActive={isSubItemActive(
																		pathname,
																		child.href,
																		href,
																	)}
																>
																	<Link
																		href={child.href as Route}
																		aria-current={
																			submenuLabelKey && pathname === child.href
																				? "page"
																				: undefined
																		}
																		onNavigate={onNavigate}
																	>
																		<span>{t(child.labelKey)}</span>
																	</Link>
																</SidebarMenuSubButton>
															</SidebarMenuSubItem>
														))}
													</SidebarMenuSub>
												</CollapsibleContent>
											</SidebarMenuItem>
										</Collapsible>
									);
								},
							)}

							{/* BORD-215: Insights top-level entry (sits just above Operations) */}
							{showInsightsItem && (
								<SidebarMenuItem>
									<SidebarMenuButton
										asChild
										tooltip={t("sidebar.insights")}
										isActive={isActivePath(pathname, "/insights")}
										className={cn(
											isActivePath(pathname, "/insights") && ACTIVE_NAV_ITEM,
										)}
									>
										<Link href={"/insights" as Route}>
											<LineChartIcon />
											<span>{t("sidebar.insights")}</span>
										</Link>
									</SidebarMenuButton>
								</SidebarMenuItem>
							)}

							{/* Operations submenu */}
							{showOperationsItem && (
								<Collapsible
									asChild
									defaultOpen={isActivePath(pathname, "/operations")}
									open={operationsOpen}
									onOpenChange={setIsOperationsOpen}
									className="group/collapsible-ops"
								>
									<SidebarMenuItem>
										<CollapsibleTrigger asChild>
											<SidebarMenuButton
												tooltip={t("sidebar.operations")}
												isActive={isActivePath(pathname, "/operations")}
												className={cn(
													isActivePath(pathname, "/operations") &&
														ACTIVE_NAV_ITEM,
												)}
											>
												<ShieldEllipsisIcon />
												<span>{t("sidebar.operations")}</span>
												<ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible-ops:rotate-90" />
											</SidebarMenuButton>
										</CollapsibleTrigger>
										<CollapsibleContent>
											<SidebarMenuSub>
												{operationSubItems.map((item) => (
													<SidebarMenuSubItem key={item.href}>
														<SidebarMenuSubButton
															asChild
															isActive={isSubItemActive(
																pathname,
																item.href,
																"/operations",
															)}
														>
															<Link href={item.href as Route}>
																<span>{item.label}</span>
															</Link>
														</SidebarMenuSubButton>
													</SidebarMenuSubItem>
												))}
											</SidebarMenuSub>
										</CollapsibleContent>
									</SidebarMenuItem>
								</Collapsible>
							)}

							{showSettingsItem && (
								<Collapsible
									asChild
									defaultOpen={isActivePath(pathname, "/settings")}
									open={settingsOpen}
									onOpenChange={setIsSettingsOpen}
									className="group/collapsible"
								>
									<SidebarMenuItem>
										<CollapsibleTrigger asChild>
											<SidebarMenuButton
												tooltip={t("sidebar.settings")}
												isActive={isActivePath(pathname, "/settings")}
												className={cn(
													isActivePath(pathname, "/settings") &&
														ACTIVE_NAV_ITEM,
												)}
											>
												<Settings2Icon />
												<span>{t("sidebar.settings")}</span>
												<ChevronRight className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
											</SidebarMenuButton>
										</CollapsibleTrigger>
										<CollapsibleContent>
											<SidebarMenuSub>
												{showGettingStartedItem && (
													<SidebarMenuSubItem>
														<SidebarMenuSubButton
															asChild
															isActive={isActivePath(
																pathname,
																"/settings/getting-started",
															)}
														>
															<Link href={"/settings/getting-started" as Route}>
																<span>{t("sidebar.gettingStarted")}</span>
															</Link>
														</SidebarMenuSubButton>
													</SidebarMenuSubItem>
												)}

												{visibleSettingsGroups.map((group) => (
													<Fragment key={group.labelKey}>
														<SidebarMenuSubItem className="pt-2">
															<span className="px-2 text-[10px] font-semibold uppercase tracking-wider text-sidebar-foreground/40">
																{t(group.labelKey)}
															</span>
														</SidebarMenuSubItem>
														{group.items.map(({ href, labelKey }) => (
															<SidebarMenuSubItem key={href}>
																<SidebarMenuSubButton
																	asChild
																	isActive={isActivePath(pathname, href)}
																>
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
							)}
						</SidebarMenu>
					</SidebarGroupContent>
				</SidebarGroup>
			</SidebarContent>

			<SidebarFooter className="gap-3 px-3 pb-3 pt-2">
				<SidebarMenu>
					{onMargaretOpen && (
						<SidebarMenuItem>
							<SidebarMenuButton
								type="button"
								className="operator-sidebar-assistant"
								onClick={onMargaretOpen}
								onPointerEnter={onMargaretPrefetch}
								onFocus={onMargaretPrefetch}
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
						<UserButton
							appearance="sidebar"
							displayName={userDisplayName}
							email={userEmail}
							onBeforeSignOut={resetPostHogUser}
							labels={{
								operatorFallback: t("auth.userButton.operatorFallback"),
								signingOut: t("auth.userButton.signingOut"),
								userSettings: t("auth.userButton.userSettings"),
								language: t("auth.userButton.language"),
								changePassword: t("auth.userButton.changePassword"),
								logOut: t("auth.userButton.logOut"),
							}}
						/>
					</SidebarMenuItem>
					<SidebarMenuItem>
						<div className="group-data-[collapsible=icon]:hidden flex flex-col gap-0.5 px-2 pb-1 text-[10px] text-sidebar-foreground/35 font-mono leading-tight">
							<span>
								v{appVersion}
								{buildVersion ? ` · ${buildVersion.slice(0, 12)}` : ""}
							</span>
							<span>&copy; {new Date().getFullYear()} Switchbord.ai</span>
						</div>
					</SidebarMenuItem>
				</SidebarMenu>
			</SidebarFooter>
			<SupportDialog
				open={isSupportOpen}
				onOpenChange={setIsSupportOpen}
				workspaceSlug={currentWorkspace.slug}
				buildVersion={buildVersion}
			/>
		</Sidebar>
	);
};
