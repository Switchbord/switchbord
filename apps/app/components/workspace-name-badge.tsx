"use client";

import { useSidebar } from "@repo/design-system/components/ui/sidebar";

/**
 * Shows the workspace name in the top-bar when the sidebar is collapsed.
 * Rendered as a client component so it can read the sidebar state via useSidebar().
 */
export function WorkspaceNameBadge({ name }: { name: string }) {
	const { state } = useSidebar();

	if (state !== "collapsed") {
		return null;
	}

	return (
		<span className="text-sm font-medium text-foreground truncate max-w-[160px]">
			{name}
		</span>
	);
}
