import { cn } from "@repo/design-system/lib/utils";
import type { LucideIcon } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { Button } from "./ui/button";

export type EmptyStateAction = {
	label: string;
	onClick?: () => void;
	href?: string;
};

export type EmptyStateProps = {
	icon: LucideIcon;
	title: string;
	description: string;
	action?: EmptyStateAction;
	secondaryAction?: { label: string; href: string };
	className?: string;
};

export function EmptyState({
	icon: Icon,
	title,
	description,
	action,
	secondaryAction,
	className,
}: EmptyStateProps) {
	const ActionButton = action ? (
		action.href ? (
			<Button asChild size="sm">
				<Link href={action.href as Route}>{action.label}</Link>
			</Button>
		) : (
			<Button size="sm" onClick={action.onClick}>
				{action.label}
			</Button>
		)
	) : null;

	return (
		<div
			className={cn(
				"flex flex-col items-center justify-center gap-4 py-12 text-center",
				className,
			)}
		>
			<div className="flex size-10 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-400">
				<Icon className="size-5" strokeWidth={2} />
			</div>
			<div className="space-y-1">
				<h3 className="text-base font-display tracking-tight">{title}</h3>
				<p className="text-sm text-muted-foreground max-w-sm mx-auto">
					{description}
				</p>
			</div>
			{(ActionButton || secondaryAction) && (
				<div className="flex items-center gap-3">
					{ActionButton}
					{secondaryAction && (
						<Link
							href={secondaryAction.href as Route}
							className="text-sm text-muted-foreground hover:text-foreground underline-offset-4 hover:underline"
						>
							{secondaryAction.label}
						</Link>
					)}
				</div>
			)}
		</div>
	);
}
