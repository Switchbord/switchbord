import { cn } from "@repo/design-system/lib/utils";

const readThreadSurface = "bg-card/85 hover:bg-card";
const unreadThreadHighlight =
	"bg-emerald-50/75 hover:bg-emerald-50 dark:bg-emerald-500/10";

const reviewThreadHighlight =
	"bg-violet-50/75 hover:bg-violet-50 dark:bg-violet-500/10";

// BORD-740: a conversation that has a pending GB-Agent draft staged (the
// belt-and-suspenders "draft with me" / connector draft-run outcome) is tinted
// ORANGE/amber so operators can spot "a reply is ready to review" at a glance.
// Deliberately distinct from the emerald unread highlight and the violet
// needs-human / review highlight.
const pendingDraftThreadHighlight =
	"bg-orange-50/80 hover:bg-orange-50 dark:bg-orange-500/10";

const flagThreadHighlight = {
	amber:
		"border-l-amber-500 bg-amber-50/80 hover:bg-amber-50 dark:bg-amber-500/10",
	rose: "border-l-rose-500 bg-rose-50/80 hover:bg-rose-50 dark:bg-rose-500/10",
	violet:
		"border-l-violet-500 bg-violet-50/80 hover:bg-violet-50 dark:bg-violet-500/10",
	sky: "border-l-sky-500 bg-sky-50/80 hover:bg-sky-50 dark:bg-sky-500/10",
	emerald:
		"border-l-emerald-500 bg-emerald-50/80 hover:bg-emerald-50 dark:bg-emerald-500/10",
} as const;

export type ConversationFlagTone = keyof typeof flagThreadHighlight;

export type ConversationThreadHachureTone =
	| "violet"
	| "amber"
	| "red"
	| "green";

const hachureThreadHighlight: Record<ConversationThreadHachureTone, string> = {
	violet: "border-l-violet-500 inbox-hachure-fill inbox-hachure-violet",
	amber: "border-l-amber-500 inbox-hachure-fill inbox-hachure-amber",
	red: "border-l-red-500 inbox-hachure-fill inbox-hachure-red",
	green: "border-l-emerald-500 inbox-hachure-fill inbox-hachure-green",
};

export const desktopConversationThreadRowClassName = ({
	hasLabels,
	hachureTone,
	flagTone,
	hasPendingDraft,
	hasReview,
	hasUnread,
	isSelected,
}: {
	hasLabels?: boolean;
	// Excalidraw-style diagonal hachure fill for GB-Agent generation/outcome
	// states. It has higher priority than the solid unread/review/pending fills
	// while preserving the left-border semantic colour.
	hachureTone?: ConversationThreadHachureTone | null;
	flagTone?: ConversationFlagTone | null;
	// BORD-740: orange "pending GB-Agent draft" tint. Highest-priority highlight
	// because a staged draft is the most actionable state for the operator.
	hasPendingDraft?: boolean;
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
		flagTone
			? flagThreadHighlight[flagTone]
			: hachureTone
				? hachureThreadHighlight[hachureTone]
				: hasPendingDraft
					? `border-l-orange-500 ${pendingDraftThreadHighlight}`
					: hasUnread
						? `border-l-emerald-500 ${unreadThreadHighlight}`
						: hasReview
							? `border-l-violet-500 ${reviewThreadHighlight}`
							: `border-l-transparent ${readThreadSurface}`,
		isSelected &&
			!hasUnread &&
			!hasReview &&
			!hasPendingDraft &&
			!hachureTone &&
			!flagTone
			? "bg-card"
			: undefined,
		// Thicker emerald border around the whole selected row. `ring-inset` keeps
		// it inside the `rounded-sm` box; applied for every selection state so the
		// active conversation is unmistakable regardless of unread/review status.
		// `border-l-transparent` neutralises the unread/review/pending-draft/hachure
		// left border so the emerald ring reads uniformly on all four sides instead
		// of doubling up.
		isSelected
			? "border-l-transparent ring-2 ring-inset ring-emerald-500 dark:ring-emerald-400"
			: undefined,
	);

export const mobileConversationThreadRowClassName = ({
	hachureTone,
	flagTone,
	hasPendingDraft,
	hasReview,
	hasUnread,
	isSelected,
}: {
	hachureTone?: ConversationThreadHachureTone | null;
	flagTone?: ConversationFlagTone | null;
	hasPendingDraft?: boolean;
	hasReview?: boolean;
	hasUnread: boolean;
	isSelected: boolean;
}) =>
	cn(
		"flex w-full items-center gap-3 border-b border-border/40 px-4 py-3 text-left transition-colors active:bg-muted/50",
		flagTone
			? flagThreadHighlight[flagTone]
			: hachureTone
				? hachureThreadHighlight[hachureTone]
				: hasPendingDraft
					? pendingDraftThreadHighlight
					: hasUnread
						? unreadThreadHighlight
						: hasReview
							? reviewThreadHighlight
							: isSelected
								? "bg-muted/50"
								: undefined,
	);
