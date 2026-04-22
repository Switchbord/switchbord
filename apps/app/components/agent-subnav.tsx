"use client";

import { cn } from "@repo/design-system/lib/utils";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";

type Pill = { readonly href: string; readonly label: string };

/**
 * Horizontal pill sub-navigation for agent detail pages.
 * Matches the `/web` landing nav style — borderless pills with
 * an emerald active state.
 */
export const AgentSubnav = ({ agentId }: { agentId: string }) => {
	const pathname = usePathname();
	const pills: Pill[] = [
		{ href: `/agents/${agentId}/config`, label: "Config" },
		{ href: `/agents/${agentId}/tools`, label: "Tools" },
		{ href: `/agents/${agentId}/mcp`, label: "MCP Servers" },
		{ href: `/agents/${agentId}/runs`, label: "Runs" },
	];

	return (
		<nav className="flex flex-wrap items-center gap-1 border-b border-border/70 pb-2">
			{pills.map((pill) => {
				const isActive = pathname === pill.href;
				return (
					<Link
						key={pill.href}
						href={pill.href as Route}
						className={cn(
							"inline-flex h-9 items-center rounded-md px-4 text-sm font-medium transition-colors",
							isActive
								? "bg-emerald-600 text-white hover:bg-emerald-700"
								: "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
						)}
					>
						{pill.label}
					</Link>
				);
			})}
		</nav>
	);
};
