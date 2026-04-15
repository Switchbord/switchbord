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
	SidebarHeader,
	SidebarMenu,
	SidebarMenuButton,
	SidebarMenuItem,
	SidebarMenuSub,
	SidebarMenuSubButton,
	SidebarMenuSubItem,
	useSidebar,
} from "@repo/design-system/components/ui/sidebar";
import {
	BookOpenTextIcon,
	ChevronRight,
	ContactRoundIcon,
	FileTextIcon,
	InboxIcon,
	MegaphoneIcon,
	Settings2Icon,
	ShieldEllipsisIcon,
	Sparkles,
} from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";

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
// Helpers
// ---------------------------------------------------------------------------

const isActivePath = (pathname: string, href: string) =>
	pathname === href || pathname.startsWith(`${href}/`);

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
					src="/switchbord_wordmark_black.png"
					alt="Switchbord"
					width={120}
					height={28}
					className="shrink-0"
				/>
			)}
		</Link>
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
		<Sidebar collapsible="icon">
			<SidebarHeader className="px-2 py-3">
				<SidebarLogo />
			</SidebarHeader>

			<SidebarContent>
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
