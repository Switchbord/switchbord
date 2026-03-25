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
		<>
			<Sidebar collapsible="icon" variant="inset">
				<SidebarHeader className="gap-4">
					<div className="flex flex-col gap-1 px-2">
						<p className="text-xs uppercase tracking-[0.32em] text-sidebar-foreground/60">
							GB
						</p>
						<div className="text-sm font-semibold">{workspaceName}</div>
						<p className="text-xs text-sidebar-foreground/60">
							{workspaceSlug} · {environmentLabel}
						</p>
					</div>
					<OrganizationSwitcher
						description={workspaceSlug}
						label={workspaceName}
					/>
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
				<SidebarFooter className="gap-3">
					<SidebarMenu>
						<SidebarMenuItem>
							<SidebarMenuButton
								asChild
								isActive={false}
								tooltip="Docs"
								variant="outline"
							>
								<a
									href="http://localhost:3004"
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
			<SidebarRail />
		</>
	);
};
