import { cn } from "@repo/design-system/lib/utils";

const readThreadSurface = "bg-card/85 hover:bg-card";
const unreadThreadHighlight =
	"bg-emerald-50/75 hover:bg-emerald-50 dark:bg-emerald-500/10";

export const desktopConversationThreadRowClassName = ({
	hasUnread,
	isSelected,
}: {
	hasUnread: boolean;
	isSelected: boolean;
}) =>
	cn(
		"group flex h-16 w-full items-center gap-3 rounded-none border-l-2 px-3 text-left transition-colors",
		hasUnread
			? `border-l-emerald-500 ${unreadThreadHighlight}`
			: `border-l-transparent ${readThreadSurface}`,
		isSelected && !hasUnread
			? "bg-card shadow-[inset_0_0_0_1px_var(--border)]"
			: undefined,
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
