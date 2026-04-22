// BORD-347: typing indicator UI. Renders "Alex is typing…" when one or more
// other operators are active in the conversation.

"use client";

import { cn } from "@repo/design-system/lib/utils";
import type { OperatorTypingPayload } from "./use-operator-typing";

interface TypingIndicatorProps {
	readonly typers: readonly OperatorTypingPayload[];
	readonly className?: string;
}

export const formatTypersLabel = (
	typers: readonly OperatorTypingPayload[],
): string | null => {
	if (typers.length === 0) return null;
	if (typers.length === 1) return `${typers[0].operatorName} is typing…`;
	if (typers.length === 2)
		return `${typers[0].operatorName} and ${typers[1].operatorName} are typing…`;
	return `${typers[0].operatorName} and ${typers.length - 1} others are typing…`;
};

export const TypingIndicator = ({
	typers,
	className,
}: TypingIndicatorProps) => {
	const label = formatTypersLabel(typers);
	if (!label) return null;
	return (
		<div
			role="status"
			aria-live="polite"
			className={cn(
				"inline-flex items-center gap-2 rounded-full bg-muted/60 px-3 py-1 text-xs text-muted-foreground",
				className,
			)}
		>
			<span className="flex gap-0.5" aria-hidden>
				<span className="size-1 animate-bounce rounded-full bg-muted-foreground" />
				<span
					className="size-1 animate-bounce rounded-full bg-muted-foreground"
					style={{ animationDelay: "0.15s" }}
				/>
				<span
					className="size-1 animate-bounce rounded-full bg-muted-foreground"
					style={{ animationDelay: "0.3s" }}
				/>
			</span>
			<span>{label}</span>
		</div>
	);
};
