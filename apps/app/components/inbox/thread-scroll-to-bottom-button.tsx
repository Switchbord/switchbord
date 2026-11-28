"use client";

import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import { cn } from "@repo/design-system/lib/utils";
import { ChevronDownIcon } from "lucide-react";
import type { MouseEvent } from "react";

export const MAX_SCROLL_TO_BOTTOM_BADGE_COUNT = 99;

export const formatScrollToBottomBadgeCount = (count: number): string =>
	count > MAX_SCROLL_TO_BOTTOM_BADGE_COUNT
		? `${MAX_SCROLL_TO_BOTTOM_BADGE_COUNT}+`
		: String(count);

/**
 * WhatsApp-style round "jump to latest" button floating over the bottom-right
 * corner of the message pane. It is absolutely positioned inside the pane's
 * `relative` scroll region, so showing or hiding it never shifts the layout.
 * The pane only mounts it while the operator is scrolled away from the bottom.
 */
export const ThreadScrollToBottomButton = ({
	count,
	label,
	onClick,
	className,
}: {
	/** Incoming messages that arrived while the operator was scrolled up. */
	readonly count: number;
	/** Accessible name; already includes the count when there is one. */
	readonly label: string;
	readonly onClick: (event: MouseEvent<HTMLButtonElement>) => void;
	readonly className?: string;
}) => (
	<Button
		type="button"
		variant="outline"
		size="icon-lg"
		aria-label={label}
		title={label}
		data-testid="thread-scroll-to-bottom"
		onClick={onClick}
		className={cn(
			"absolute right-5 bottom-4 z-20 rounded-full bg-background/95 text-muted-foreground shadow-md backdrop-blur animate-in fade-in-0 zoom-in-95 hover:text-foreground supports-[backdrop-filter]:bg-background/80 dark:bg-background/90",
			className,
		)}
	>
		<ChevronDownIcon className="size-5" aria-hidden="true" />
		{count > 0 ? (
			<Badge
				aria-hidden="true"
				data-testid="thread-scroll-to-bottom-count"
				className="absolute -top-2 -right-2 h-5 min-w-5 border-background bg-emerald-500 px-1.5 tabular-nums text-white dark:bg-emerald-500"
			>
				{formatScrollToBottomBadgeCount(count)}
			</Badge>
		) : null}
	</Button>
);
