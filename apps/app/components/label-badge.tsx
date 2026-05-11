"use client";

import type { ConversationLabel } from "@repo/database";

// ── Types ──────────────────────────────────────────────────────────────

interface LabelBadgeProps {
	readonly label: ConversationLabel;
	readonly size?: "sm" | "default";
}

// ── Component ──────────────────────────────────────────────────────────

export const LabelBadge = ({ label, size = "default" }: LabelBadgeProps) => {
	const sizeClasses =
		size === "sm" ? "px-1.5 py-0 text-[10px]" : "px-2 py-0.5 text-xs";

	return (
		<span
			className={`inline-flex max-w-full shrink-0 items-center gap-1 truncate rounded-full border border-border/50 font-medium ${sizeClasses}`}
			style={{
				backgroundColor: `${label.color}15`,
				color: label.color,
				borderColor: `${label.color}40`,
			}}
		>
			<span
				className="size-1.5 shrink-0 rounded-full"
				style={{ backgroundColor: label.color }}
			/>
			{label.name}
		</span>
	);
};
