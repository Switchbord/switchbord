import { cn } from "@repo/design-system/lib/utils";

const unreadThreadHighlight = "bg-emerald-50/50 dark:bg-emerald-500/10";

export const desktopConversationThreadRowClassName = ({
	hasUnread,
	isSelected,
}: {
	hasUnread: boolean;
	isSelected: boolean;
}) =>
	cn(
		"group flex h-16 w-full items-center gap-3 rounded-none border-l-2 px-3 text-left transition-colors hover:bg-sidebar-accent/60",
		hasUnread
			? `border-l-emerald-500 ${unreadThreadHighlight}`
			: "border-l-transparent",
		isSelected && !hasUnread ? "bg-sidebar-accent" : undefined,
	);

export const mobileConversationThreadRowClassName = ({
	hasUnread,
	isSelected,
}: {
	hasUnread: boolean;
	isSelected: boolean;
}) =>
	cn(
		"flex w-full items-center gap-3 border-b border-border/40 px-4 py-3 text-left transition-colors active:bg-muted/50",
		hasUnread ? unreadThreadHighlight : isSelected ? "bg-muted/50" : undefined,
	);
