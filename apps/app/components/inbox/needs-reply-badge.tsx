import { cn } from "@repo/design-system/lib/utils";

const BADGE_CLASS =
	"inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-rose-600 text-[10px] font-bold leading-none text-white shadow-sm dark:bg-rose-500";

/**
 * The red "!" on a conversation the AI triage says still needs a reply
 * (Settings → Inbox → Needs-a-reply triage). Its title shows the model's
 * reason. With `onClick` it is a button that opens the chat like the rest of
 * the row, kept out of the tab order because the row's own button does that;
 * without it (inside a row that is itself a button) it is a plain image.
 */
export const NeedsReplyBadge = ({
	label,
	reason,
	onClick,
	className,
}: {
	readonly label: string;
	readonly reason: string | null;
	readonly onClick?: () => void;
	readonly className?: string;
}) => {
	const title = reason ? `${label}: ${reason}` : label;
	if (!onClick) {
		return (
			<span
				role="img"
				title={title}
				aria-label={title}
				data-testid="conversation-row-needs-reply"
				className={cn(BADGE_CLASS, className)}
			>
				!
			</span>
		);
	}
	return (
		<button
			type="button"
			tabIndex={-1}
			title={title}
			aria-label={title}
			data-testid="conversation-row-needs-reply"
			onClick={onClick}
			className={cn(
				"pointer-events-auto cursor-pointer",
				BADGE_CLASS,
				className,
			)}
		>
			!
		</button>
	);
};
