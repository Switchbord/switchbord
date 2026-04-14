"use client";

import { OrganizationSwitcher, UserButton } from "@repo/auth/client";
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
	SidebarRail,
} from "@repo/design-system/components/ui/sidebar";
import {
	BookOpenTextIcon,
	BoxesIcon,
	ContactRoundIcon,
	FolderKanbanIcon,
	KeyRoundIcon,
	MessageSquareIcon,
	Settings2Icon,
	ShieldEllipsisIcon,
	SidebarIcon,
	Sparkles,
	WaypointsIcon,
} from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";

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

const settingsNav: NavCollapsible = {
	label: "Settings",
	icon: Settings2Icon,
	items: [
		{ href: "/setup", label: "Setup" },
		{ href: "/settings", label: "General" },
		{ href: "/settings?tab=provider", label: "Provider" },
		{ href: "/settings?tab=ai-providers", label: "AI Providers" },
		{ href: "/settings?tab=api-keys", label: "API Keys" },
		{ href: "/settings?tab=usage", label: "Usage" },
		{ href: "/settings?tab=customer-data", label: "Customer Data" },
		{ href: "/settings?tab=billing", label: "Billing" },
	],
};

const isActive = (pathname: string, href: string) => {
	// Strip query params for matching
	const cleanPath = href.split("?")[0];
	const cleanHref = href;

	// For query-param routes, match exactly on the path
	if (href.includes("?")) {
		if (pathname === cleanPath) {
			// Match only when no other settings tab is active and this is the default
			return href === "/settings" && !cleanHref.includes("?");
		}
		// Check if current URL + query matches
		return false; // will be handled by isActiveTab below
	}

	return pathname === cleanPath || pathname.startsWith(`${cleanPath}/`);
};

const isActiveTab = (pathname: string, searchParams: string, href: string) => {
	if (!href.includes("?")) return false;
	const [path, query] = href.split("?");
	if (pathname !== path) return false;
	return searchParams.includes(query);
};

function isCollapsible(entry: NavEntry): entry is NavCollapsible {
	return "items" in entry;
}

export const OperatorSidebar = ({
	environmentLabel,
	workspaceName,
	workspaceSlug,
	onMargaretOpen,
}: {
	environmentLabel: string;
	workspaceName: string;
	workspaceSlug: string;
	onMargaretOpen?: () => void;
}) => {
	const pathname = usePathname();

	const isItemActive = (href: string) => {
		const cleanPath = href.split("?")[0];
		if (href.includes("?")) {
			return false; // query-param tabs handled separately
		}
		return pathname === cleanPath || pathname.startsWith(`${cleanPath}/`);
	};

	return (
		<Sidebar collapsible="icon" variant="inset" className="dark">
			<SidebarHeader>
				<SidebarMenu>
					<SidebarMenuItem>
						<div className="flex justify-center items-center gap-2 px-2 py-3">
							<Image
								src="/switchbord_icon_transparent.png"
								alt="Switchbord"
								width={28}
								height={28}
								className="shrink-0 group-data-[collapsible=icon]:block hidden"
							/>
							<div className="group-data-[collapsible=icon]:hidden flex items-center gap-2">
								<Image
									src="/switchbord_icon_transparent.png"
									alt="Switchbord"
									width={24}
									height={24}
								/>
								<span className="text-sm font-semibold text-white">
									switchbord
								</span>
							</div>
						</div>
					</SidebarMenuItem>
					<SidebarMenuItem>
						<OrganizationSwitcher
							description={`${workspaceSlug} · ${environmentLabel}`}
							label={workspaceName}
						/>
					</SidebarMenuItem>
				</SidebarMenu>
			</SidebarHeader>

			<SidebarContent>
				{/* Main nav items */}
				<SidebarGroup>
					<SidebarGroupContent>
						<SidebarMenu>
							{navigation.map((entry) => {
								if (!isCollapsible(entry)) {
									const Icon = entry.icon;
									return (
										<SidebarMenuItem key={entry.label}>
											<SidebarMenuButton
												asChild
												isActive={isItemActive(entry.href)}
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
								const isAnyChildActive = entry.items.some((sub) =>
									sub.href.includes("?")
										? false
										: pathname === sub.href.split("?")[0] ||
											pathname.startsWith(`${sub.href.split("?")[0]}/`),
								);

								return (
									<Collapsible
										key={entry.label}
										asChild
										defaultOpen={isAnyChildActive}
										className="group/collapsible"
									>
										<SidebarMenuItem>
											<CollapsibleTrigger asChild>
												<SidebarMenuButton tooltip={entry.label}>
													<Icon />
													<span>{entry.label}</span>
													<SidebarIcon className="ml-auto size-4 transition-transform group-data-[state=open]/collapsible:rotate-90" />
												</SidebarMenuButton>
											</CollapsibleTrigger>
											<CollapsibleContent>
												<SidebarMenuSub>
													{entry.items.map((sub) => (
														<SidebarMenuSubItem key={sub.href}>
															<SidebarMenuSubButton
																asChild
																isActive={isItemActive(sub.href)}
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

				{/* Settings collapsible group */}
				<SidebarGroup>
					<SidebarGroupLabel>{settingsNav.label}</SidebarGroupLabel>
					<SidebarGroupContent>
						<SidebarMenu>
							{settingsNav.items.map((sub) => (
								<SidebarMenuItem key={sub.href}>
									<SidebarMenuButton
										asChild
										isActive={isItemActive(sub.href)}
										tooltip={sub.label}
										size="sm"
									>
										<Link href={sub.href as Route}>
											{sub.label === "AI Providers" ? (
												<Sparkles className="size-3.5" />
											) : sub.label === "API Keys" ? (
												<KeyRoundIcon className="size-3.5" />
											) : sub.label === "Setup" ? (
												<Settings2Icon className="size-3.5" />
											) : (
												<SidebarIcon className="size-3.5 opacity-0" />
											)}
											<span>{sub.label}</span>
										</Link>
									</SidebarMenuButton>
								</SidebarMenuItem>
							))}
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
				<UserButton />
			</SidebarFooter>

			<SidebarRail />
		</Sidebar>
	);
};
