"use client";

import { UserButton } from "@repo/auth/client";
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
	useSidebar,
} from "@repo/design-system/components/ui/sidebar";
import {
	BookOpenTextIcon,
	ContactRoundIcon,
	FileTextIcon,
	InboxIcon,
	MegaphoneIcon,
	Settings2Icon,
	ShieldEllipsisIcon,
	Sparkles,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";

// ---------------------------------------------------------------------------
// Navigation data
// ---------------------------------------------------------------------------

const navItems = [
	{ href: "/inbox", icon: InboxIcon, label: "Inbox" },
	{ href: "/contacts", icon: ContactRoundIcon, label: "Contacts" },
	{ href: "/campaigns", icon: MegaphoneIcon, label: "Campaigns" },
	{ href: "/templates", icon: FileTextIcon, label: "Templates" },
	{ href: "/operations", icon: ShieldEllipsisIcon, label: "Operations" },
] as const;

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
							{navItems.map(({ href, icon: Icon, label }) => (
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
						<SidebarMenuButton
							asChild
							tooltip="Settings"
							isActive={isActivePath(pathname, "/settings")}
						>
							<Link href="/settings">
								<Settings2Icon />
								<span>Settings</span>
							</Link>
						</SidebarMenuButton>
					</SidebarMenuItem>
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
