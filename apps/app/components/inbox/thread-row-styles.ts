import { cn } from "@repo/design-system/lib/utils";

const readThreadSurface = "bg-card/85 hover:bg-card";
const unreadThreadHighlight =
	"bg-emerald-50/75 hover:bg-emerald-50 dark:bg-emerald-500/10";

const reviewThreadHighlight =
	"bg-violet-50/75 hover:bg-violet-50 dark:bg-violet-500/10";

export const desktopConversationThreadRowClassName = ({
	hasLabels,
	hasReview,
	hasUnread,
	isSelected,
}: {
	hasLabels?: boolean;
	hasReview?: boolean;
	hasUnread: boolean;
	isSelected: boolean;
}) =>
	cn(
		"group relative flex w-full items-center gap-3 rounded-sm border-l-2 px-3 text-left transition-colors",
		hasLabels ? "min-h-[4.875rem] py-2.5" : "min-h-16 py-2",
		hasUnread
			? `border-l-emerald-500 ${unreadThreadHighlight}`
			: hasReview
				? `border-l-violet-500 ${reviewThreadHighlight}`
				: `border-l-transparent ${readThreadSurface}`,
		isSelected && !hasUnread && !hasReview
			? "bg-card shadow-[inset_0_0_0_1px_var(--border)]"
			: undefined,
	);

export const mobileConversationThreadRowClassName = ({
	hasReview,
	hasUnread,
	isSelected,
}: {
	hasReview?: boolean;
	hasUnread: boolean;
	isSelected: boolean;
}) =>
	cn(
		"flex w-full items-center gap-3 border-b border-border/40 px-4 py-3 text-left transition-colors active:bg-muted/50",
		hasUnread
			? unreadThreadHighlight
			: hasReview
				? reviewThreadHighlight
				: isSelected
					? "bg-muted/50"
					: undefined,
	);
