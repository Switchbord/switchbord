"use client";

import { cn } from "@repo/design-system/lib/utils";
import {
	BookOpenIcon,
	BotIcon,
	InboxIcon,
	SettingsIcon,
	UsersIcon,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

interface TabItem {
	href: Route;
	label: string;
	icon: ReactNode;
	badge?: number;
}

interface MobileBottomBarProps {
	/** Unread conversation count shown as a badge on the Inbox tab. */
	inboxUnreadCount?: number;
}

const tabs: Omit<TabItem, "badge">[] = [
	{
		href: "/inbox" as Route,
		label: "Inbox",
		icon: <InboxIcon className="size-5" />,
	},
	{
		href: "/contacts" as Route,
		label: "Contacts",
		icon: <UsersIcon className="size-5" />,
	},
	{
		href: "/campaigns" as Route,
		label: "Campaigns",
		icon: <BookOpenIcon className="size-5" />,
	},
	{
		href: "/agents" as Route,
		label: "Agents",
		icon: <BotIcon className="size-5" />,
	},
	{
		href: "/settings" as Route,
		label: "Settings",
		icon: <SettingsIcon className="size-5" />,
	},
];

export const MobileBottomBar = ({
	inboxUnreadCount = 0,
}: MobileBottomBarProps) => {
	const pathname = usePathname();

	return (
		<nav
			className="fixed inset-x-0 bottom-0 z-50 flex md:hidden h-14 items-center justify-around border-t border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80"
			aria-label="Mobile navigation"
		>
			{tabs.map((tab) => {
				const isActive =
					tab.href === "/inbox"
						? pathname === "/" || pathname.startsWith("/inbox")
						: pathname.startsWith(tab.href);

				return (
					<Link
						key={tab.href}
						href={tab.href}
						role="tab"
						aria-selected={isActive}
						className={cn(
							"relative flex flex-col items-center gap-0.5 px-2 py-1 text-[10px] font-medium transition-colors",
							isActive
								? "text-emerald-600 dark:text-emerald-400"
								: "text-muted-foreground hover:text-foreground",
						)}
					>
						<div className="relative">
							{tab.icon}
							{tab.href === "/inbox" && inboxUnreadCount > 0 ? (
								<span className="absolute -right-2 -top-1 flex size-4 items-center justify-center rounded-full bg-emerald-600 text-[9px] font-bold leading-none text-white dark:bg-emerald-500">
									{inboxUnreadCount > 99 ? "99+" : inboxUnreadCount}
								</span>
							) : null}
						</div>
						<span>{tab.label}</span>
					</Link>
				);
			})}
		</nav>
	);
};
