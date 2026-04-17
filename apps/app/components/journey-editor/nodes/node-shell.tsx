"use client";

import type { JourneyNodeType } from "@repo/domain";
import { JOURNEY_NODE_META } from "@repo/domain";
import { cn } from "@repo/design-system/lib/utils";
import type { ReactNode } from "react";
import { ACCENT_BG, ACCENT_FG, NODE_ICONS } from "../node-icons";

interface NodeShellProps {
	readonly kind: JourneyNodeType;
	readonly title: string;
	readonly selected?: boolean;
	readonly subtitle?: string;
	readonly children?: ReactNode;
	readonly footer?: ReactNode;
}

export const NodeShell = ({
	kind,
	title,
	subtitle,
	selected,
	children,
	footer,
}: NodeShellProps) => {
	const meta = JOURNEY_NODE_META[kind];
	const Icon = NODE_ICONS[kind];

	return (
		<div
			className={cn(
				"relative w-[256px] overflow-hidden rounded-2xl border bg-background text-sm shadow-sm transition",
				selected
					? "border-primary shadow-lg ring-2 ring-primary/30"
					: "border-border/70 hover:border-border",
			)}
		>
			<div
				className={cn(
					"absolute left-0 top-0 h-full w-1",
					ACCENT_BG[meta.accent],
				)}
				aria-hidden
			/>
			<div className="flex items-start gap-3 p-3 pl-4">
				<div
					className={cn(
						"flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted",
						ACCENT_FG[meta.accent],
					)}
				>
					<Icon className="size-4" />
				</div>
				<div className="flex min-w-0 flex-1 flex-col">
					<div className="truncate font-display text-sm font-semibold leading-tight">
						{title}
					</div>
					{subtitle ? (
						<div className="mt-0.5 truncate text-xs text-muted-foreground">
							{subtitle}
						</div>
					) : null}
				</div>
			</div>
			{children ? (
				<div className="border-t border-border/60 bg-muted/30 px-4 py-2 text-xs text-muted-foreground">
					{children}
				</div>
			) : null}
			{footer ? (
				<div className="flex items-center justify-between border-t border-border/60 px-4 py-2 text-[11px]">
					{footer}
				</div>
			) : null}
		</div>
	);
};
