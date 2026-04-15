"use client";

import { UserButton } from "@repo/auth/client";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "@repo/design-system/components/ui/collapsible";
import {
	Sidebar,
	SidebarContent,
	SidebarFooter,
	SidebarGroup,
	SidebarGroupContent,
	SidebarGroupLabel,
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuSub,
	SidebarMenuSubButton,
	SidebarMenuSubItem,
} from "@repo/design-system/components/ui/sidebar";
import {
	BookOpenTextIcon,
	BoxesIcon,
	ChevronRight,
	ContactRoundIcon,
	KeyRoundIcon,
	MessageSquareIcon,
	Settings2Icon,
	ShieldEllipsisIcon,
	Sparkles,
} from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useSettingsStore } from "@/stores";

// ---------------------------------------------------------------------------
// Navigation data
// ---------------------------------------------------------------------------

type NavItem = {
	label: string;
	href: Route;
	icon: typeof MessageSquareIcon;
};

type NavCollapsible = {
	label: string;
	icon: typeof MessageSquareIcon;
	items: { label: string; href: Route }[];
};

type NavEntry = NavItem | NavCollapsible;

/** Main navigation items (always visible) */
const navigation: NavEntry[] = [
	{ href: "/inbox", label: "Inbox", icon: MessageSquareIcon },
	{ href: "/contacts", label: "Contacts", icon: ContactRoundIcon },
	{
		label: "Automations",
		icon: BoxesIcon,
		items: [
			{ href: "/templates", label: "Templates" },
			{ href: "/campaigns", label: "Campaigns" },
			{ href: "/journeys", label: "Journeys" },
		],
	},
	{
		label: "Operations",
		icon: ShieldEllipsisIcon,
		items: [
			{ href: "/operations", label: "Operations" },
			{ href: "/runtime", label: "Runtime" },
		],
	},
];

/** Settings items — flat list under Settings group label */
const settingsItems = [
	{ href: "/setup" as Route, label: "Setup", icon: Settings2Icon },
	{ href: "/settings" as Route, label: "General", icon: ChevronRight },
	{
		href: "/settings?tab=provider" as Route,
		label: "Provider",
		icon: ChevronRight,
	},
	{
		href: "/settings?tab=ai-providers" as Route,
		label: "AI Providers",
		icon: Sparkles,
	},
	{
		href: "/settings?tab=api-keys" as Route,
		label: "API Keys",
		icon: KeyRoundIcon,
	},
	{ href: "/settings?tab=usage" as Route, label: "Usage", icon: ChevronRight },
	{
		href: "/settings?tab=customer-data" as Route,
		label: "Customer Data",
		icon: ChevronRight,
	},
	{
		href: "/settings?tab=billing" as Route,
		label: "Billing",
		icon: ChevronRight,
	},
];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const isActivePath = (pathname: string, href: string) => {
	const cleanPath = href.split("?")[0];
	if (href.includes("?")) return false;
	return pathname === cleanPath || pathname.startsWith(`${cleanPath}/`);
};

function isCollapsible(entry: NavEntry): entry is NavCollapsible {
	return "items" in entry;
}

// ---------------------------------------------------------------------------
// Left icon rail (sidebar-09 left panel)
// ---------------------------------------------------------------------------

function LeftIconRail({
	navigation,
	settingsItems,
	pathname,
}: {
	navigation: NavEntry[];
	settingsItems: { href: Route; label: string; icon: typeof Sparkles }[];
	pathname: string;
}) {
	return (
		<Sidebar
			collapsible="none"
			className="w-[calc(var(--sidebar-width-icon)+1px)]! border-r"
		>
			<SidebarHeader>
				<SidebarMenu>
					<SidebarMenuItem>
						<SidebarMenuButton size="lg" asChild className="md:h-8 md:p-0">
							<Link href="/inbox">
								<div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
									<Image
										src="/switchbord_icon_transparent.png"
										alt="Switchbord"
										width={20}
										height={20}
									/>
								</div>
								<div className="grid flex-1 text-left text-sm leading-tight">
									<span className="truncate font-medium">switchbord</span>
								</div>
							</Link>
						</SidebarMenuButton>
					</SidebarMenuItem>
				</SidebarMenu>
			</SidebarHeader>
			<SidebarContent>
				<SidebarGroup>
					<SidebarGroupContent className="px-1.5 md:px-0">
						<SidebarMenu>
							{navigation.map((entry) => {
								const Icon = entry.icon;
								if (!isCollapsible(entry)) {
									return (
										<SidebarMenuItem key={entry.label}>
											<SidebarMenuButton
												tooltip={entry.label}
												isActive={isActivePath(pathname, entry.href)}
												className="px-2.5 md:px-2"
											>
												<Link href={entry.href}>
													<Icon />
													<span>{entry.label}</span>
												</Link>
											</SidebarMenuButton>
										</SidebarMenuItem>
									);
								}
								// Collapsible groups — show icon with tooltip, click opens right panel
								const anyActive = entry.items.some(
									(si) =>
										isActivePath(pathname, si.href) ||
										pathname.startsWith(`${si.href.split("?")[0]}/`),
								);
								return (
									<SidebarMenuItem key={entry.label}>
										<SidebarMenuButton
											tooltip={entry.label}
											isActive={anyActive}
											className="px-2.5 md:px-2"
										>
											<Link href={entry.items[0].href}>
												<Icon />
												<span>{entry.label}</span>
											</Link>
										</SidebarMenuButton>
									</SidebarMenuItem>
								);
							})}
						</SidebarMenu>
					</SidebarGroupContent>
				</SidebarGroup>

				<SidebarGroup className="mt-auto">
					<SidebarGroupContent className="px-1.5 md:px-0">
						<SidebarMenu>
							{settingsItems.map((item) => {
								const Icon = item.icon;
								return (
									<SidebarMenuItem key={item.label}>
										<SidebarMenuButton
											tooltip={item.label}
											isActive={isActivePath(pathname, item.href)}
											className="px-2.5 md:px-2"
										>
											<Link href={item.href}>
												<Icon />
												<span>{item.label}</span>
											</Link>
										</SidebarMenuButton>
									</SidebarMenuItem>
								);
							})}
						</SidebarMenu>
					</SidebarGroupContent>
				</SidebarGroup>
			</SidebarContent>
			<SidebarFooter>
				<SidebarMenu>
					<SidebarMenuItem>
						<SidebarMenuButton tooltip="Docs" className="px-2.5 md:px-2">
							<a
								href="https://docs.switchbord.ai"
								rel="noreferrer"
								target="_blank"
							>
								<BookOpenTextIcon />
							</a>
						</SidebarMenuButton>
					</SidebarMenuItem>
				</SidebarMenu>
				<UserButton />
			</SidebarFooter>
		</Sidebar>
	);
}

// ---------------------------------------------------------------------------
// Right content panel (sidebar-09 right panel)
// ---------------------------------------------------------------------------

function RightContentPanel({
	navigation,
	settingsItems,
	pathname,
	onMargaretOpen,
}: {
	navigation: NavEntry[];
	settingsItems: { href: Route; label: string; icon: typeof Sparkles }[];
	pathname: string;
	onMargaretOpen?: () => void;
}) {
	const { dirtyPanels } = useSettingsStore();
	const hasUnsavedSettings = dirtyPanels.size > 0;
	return (
		<Sidebar collapsible="none" className="hidden flex-1 md:flex">
			<SidebarHeader className="gap-3.5 border-b p-4">
				<div className="text-base font-medium text-foreground">Navigation</div>
			</SidebarHeader>
			<SidebarContent>
				{/* Main nav groups */}
				<SidebarGroup>
					<SidebarGroupLabel>Platform</SidebarGroupLabel>
					<SidebarGroupContent>
						<SidebarMenu>
							{navigation.map((entry) => {
								if (!isCollapsible(entry)) {
									const Icon = entry.icon;
									return (
										<SidebarMenuItem key={entry.label}>
											<SidebarMenuButton
												asChild
												isActive={isActivePath(pathname, entry.href)}
												tooltip={entry.label}
											>
												<Link href={entry.href}>
													<Icon />
													<span>{entry.label}</span>
												</Link>
											</SidebarMenuButton>
										</SidebarMenuItem>
									);
								}

								const Icon = entry.icon;
								const anyActive = entry.items.some(
									(si) =>
										isActivePath(pathname, si.href) ||
										pathname.startsWith(`${si.href.split("?")[0]}/`),
								);

								return (
									<Collapsible
										key={entry.label}
										asChild
										defaultOpen={anyActive}
										className="group/collapsible"
									>
										<SidebarMenuItem>
											<CollapsibleTrigger asChild>
												<SidebarMenuButton tooltip={entry.label}>
													<Icon />
													<span>{entry.label}</span>
													<ChevronRight className="ml-auto size-4 transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
												</SidebarMenuButton>
											</CollapsibleTrigger>
											<CollapsibleContent>
												<SidebarMenuSub>
													{entry.items.map((sub) => (
														<SidebarMenuSubItem key={sub.href}>
															<SidebarMenuSubButton
																asChild
																isActive={isActivePath(pathname, sub.href)}
															>
																<Link href={sub.href as Route}>
																	{sub.label}
																</Link>
															</SidebarMenuSubButton>
														</SidebarMenuSubItem>
													))}
												</SidebarMenuSub>
											</CollapsibleContent>
										</SidebarMenuItem>
									</Collapsible>
								);
							})}
						</SidebarMenu>
					</SidebarGroupContent>
				</SidebarGroup>

				{/* Settings group */}
				<SidebarGroup>
					<SidebarGroupLabel>
						Settings
						{hasUnsavedSettings && (
							<span className="ml-auto size-2 rounded-full bg-amber-500" />
						)}
					</SidebarGroupLabel>
					<SidebarGroupContent>
						<SidebarMenu>
							{settingsItems.map((item) => {
								const Icon = item.icon;
								return (
									<SidebarMenuItem key={item.label}>
										<SidebarMenuButton
											asChild
											isActive={isActivePath(pathname, item.href)}
											tooltip={item.label}
											size="sm"
										>
											<Link href={item.href}>
												<Icon className="size-3.5" />
												<span>{item.label}</span>
											</Link>
										</SidebarMenuButton>
									</SidebarMenuItem>
								);
							})}
						</SidebarMenu>
					</SidebarGroupContent>
				</SidebarGroup>
			</SidebarContent>

			<SidebarFooter>
				<SidebarMenu>
					{onMargaretOpen && (
						<SidebarMenuItem>
							<SidebarMenuButton
								type="button"
								onClick={onMargaretOpen}
								tooltip="Margaret — AI Assistant"
								variant="outline"
								className="text-emerald-400 hover:text-emerald-300"
							>
								<Sparkles />
								<span>Margaret</span>
							</SidebarMenuButton>
						</SidebarMenuItem>
					)}
					<SidebarMenuItem>
						<SidebarMenuButton
							asChild
							isActive={false}
							tooltip="Docs"
							variant="outline"
						>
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
			</SidebarFooter>
		</Sidebar>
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
}: {
	environmentLabel: string;
	workspaceName: string;
	workspaceSlug: string;
	onMargaretOpen?: () => void;
}) => {
	const pathname = usePathname();

	return (
		<Sidebar
			collapsible="icon"
			className="overflow-hidden *:data-[sidebar=sidebar]:flex-row"
		>
			{/* Left icon rail — always visible, never collapses to 0 */}
			<LeftIconRail
				navigation={navigation}
				settingsItems={settingsItems}
				pathname={pathname}
			/>

			{/* Right content panel — shows nested items when open */}
			<RightContentPanel
				navigation={navigation}
				settingsItems={settingsItems}
				pathname={pathname}
				onMargaretOpen={onMargaretOpen}
			/>
		</Sidebar>
	);
};
