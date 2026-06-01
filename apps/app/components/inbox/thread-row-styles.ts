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
		// Scope the transition to colour + box-shadow (the ring) + transform so the
		// press depress and emerald selection ring animate, WITHOUT animating the
		// `min-h`/`py` that toggle with `hasLabels` (that would jank on realtime
		// label changes). `transform-gpu` keeps the press crisp; the scale is gated
		// behind `motion-safe` so reduced-motion users don't get the depress effect.
		"group relative flex w-full items-center gap-3 rounded-sm border-l-2 px-3 text-left transition-[background-color,border-color,box-shadow,transform] transform-gpu motion-safe:active:scale-[0.985]",
		hasLabels ? "min-h-[4.875rem] py-2.5" : "min-h-16 py-2",
		hasUnread
			? `border-l-emerald-500 ${unreadThreadHighlight}`
			: hasReview
				? `border-l-violet-500 ${reviewThreadHighlight}`
				: `border-l-transparent ${readThreadSurface}`,
		isSelected && !hasUnread && !hasReview ? "bg-card" : undefined,
		// Thicker emerald border around the whole selected row. `ring-inset` keeps
		// it inside the `rounded-sm` box; applied for every selection state so the
		// active conversation is unmistakable regardless of unread/review status.
		// `border-l-transparent` neutralises the unread/review left border so the
		// emerald ring reads uniformly on all four sides instead of doubling up.
		isSelected
			? "border-l-transparent ring-2 ring-inset ring-emerald-500 dark:ring-emerald-400"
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
