"use client";

import { cn } from "@repo/design-system/lib/utils";
import {
	LayoutListIcon,
	LineChartIcon,
	ListOrderedIcon,
	PlusIcon,
	WandSparklesIcon,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";

const navItems = [
	{
		label: "Registry",
		href: "/templates",
		icon: LayoutListIcon,
		exact: true,
	},
	{
		label: "Organize",
		href: "/templates/organization",
		icon: ListOrderedIcon,
		exact: false,
	},
	{
		label: "Performance",
		href: "/templates/performance",
		icon: LineChartIcon,
		exact: false,
	},
	{
		label: "New template",
		href: "/templates/new",
		icon: PlusIcon,
		exact: false,
	},
	{
		label: "Template Studio",
		href: "/templates/studio",
		icon: WandSparklesIcon,
		exact: false,
	},
] as const;

export function TemplateSubnav() {
	const pathname = usePathname();

	return (
		<nav className="flex items-center gap-1 border-b pb-0">
			{navItems.map(({ label, href, icon: Icon, exact }) => {
				const isActive = exact ? pathname === href : pathname.startsWith(href);
				return (
					<Link
						className={cn(
							"flex items-center gap-1.5 px-3 pb-3 pt-1 text-sm font-medium transition-colors",
							isActive
								? "border-b-2 border-primary text-foreground"
								: "text-muted-foreground hover:text-foreground",
						)}
						href={href as Route}
						key={href}
					>
						<Icon className="size-4" />
						{label}
					</Link>
				);
			})}
		</nav>
	);
}
