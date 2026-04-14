"use client";

import { OrganizationSwitcher, UserButton } from "@repo/auth/client";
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
	SidebarRail,
} from "@repo/design-system/components/ui/sidebar";
import {
	BookOpenTextIcon,
	BoxesIcon,
	ContactRoundIcon,
	FolderKanbanIcon,
	MessageSquareIcon,
	Settings2Icon,
	ShieldEllipsisIcon,
	WaypointsIcon,
} from "lucide-react";
import type { Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";

type NavigationItem = {
	label: string;
	href: Route;
	icon: typeof MessageSquareIcon;
};

type NavigationGroup = {
	label: string;
	items: NavigationItem[];
};

const navigationGroups: NavigationGroup[] = [
	{
		label: "Messaging",
		items: [{ href: "/inbox", label: "Inbox", icon: MessageSquareIcon }],
	},
	{
		label: "Customers",
		items: [{ href: "/contacts", label: "Contacts", icon: ContactRoundIcon }],
	},
	{
		label: "Automations",
		items: [
			{ href: "/templates", label: "Templates", icon: BoxesIcon },
			{ href: "/campaigns", label: "Campaigns", icon: FolderKanbanIcon },
			{ href: "/journeys", label: "Journeys", icon: WaypointsIcon },
		],
	},
	{
		label: "Operations",
		items: [
			{ href: "/operations", label: "Operations", icon: ShieldEllipsisIcon },
			{ href: "/runtime", label: "Runtime", icon: BookOpenTextIcon },
		],
	},
	{
		label: "Settings",
		items: [
			{ href: "/setup" as Route, label: "Setup", icon: Settings2Icon },
			{ href: "/settings", label: "Settings", icon: Settings2Icon },
		],
	},
] as const;

const isActivePath = (pathname: string, href: string) =>
	pathname === href || pathname.startsWith(`${href}/`);

export const OperatorSidebar = ({
	environmentLabel,
	workspaceName,
	workspaceSlug,
}: {
	environmentLabel: string;
	workspaceName: string;
	workspaceSlug: string;
}) => {
	const pathname = usePathname();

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
				{navigationGroups.map((group) => (
					<SidebarGroup key={group.label}>
						<SidebarGroupLabel>{group.label}</SidebarGroupLabel>
						<SidebarGroupContent>
							<SidebarMenu>
								{group.items.map((item) => {
									const Icon = item.icon;

									return (
										<SidebarMenuItem key={item.href}>
											<SidebarMenuButton
												asChild
												isActive={isActivePath(pathname, item.href)}
												tooltip={item.label}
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
				))}
			</SidebarContent>
			<SidebarFooter>
				<SidebarMenu>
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
