import { cn } from "@repo/design-system/lib/utils";
import type { ReactNode } from "react";

export interface PageHeaderProps {
	title: ReactNode;
	description?: ReactNode;
	actions?: ReactNode;
	className?: string;
}

/**
 * Shared page-section header used across workspace surfaces. Provides a
 * consistent title + optional description + optional actions row so
 * individual workspaces don't re-roll bespoke justify-between layouts.
 *
 * Ship 3 (BORD-331): extracted from ad-hoc inline headers inside
 * contacts/campaigns/templates/journeys workspace CardHeaders.
 */
export function PageHeader({
	title,
	description,
	actions,
	className,
}: PageHeaderProps) {
	return (
		<div
			className={cn("mb-6 flex items-start justify-between gap-4", className)}
		>
			<div className="space-y-1">
				<h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
				{description ? (
					<p className="text-sm text-muted-foreground">{description}</p>
				) : null}
			</div>
			{actions ? (
				<div className="flex items-center gap-2">{actions}</div>
			) : null}
		</div>
	);
}
