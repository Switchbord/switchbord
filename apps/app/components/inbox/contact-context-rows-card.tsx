"use client";

import type { ContactContextRow } from "@repo/domain";

export const ContactContextRowsCard = ({
	rows,
	title,
}: {
	readonly rows: readonly ContactContextRow[] | null | undefined;
	readonly title: string;
}) => {
	const visibleRows = (rows ?? []).filter(
		(row) => row.label.trim().length > 0 && row.value.trim().length > 0,
	);
	if (visibleRows.length === 0) return null;

	return (
		<section className="space-y-2">
			<div className="text-sm font-medium">{title}</div>
			<div className="rounded-xl border border-border/70 bg-card/40 px-3 py-2">
				<dl className="divide-y divide-border/60">
					{visibleRows.map((row) => (
						<div
							key={row.id || row.key}
							className="grid grid-cols-[minmax(0,0.85fr)_minmax(0,1fr)] items-start gap-3 py-2 first:pt-1 last:pb-1"
						>
							<dt className="truncate text-xs text-muted-foreground">
								{row.label}
							</dt>
							<dd className="min-w-0 break-words text-right text-xs font-medium text-foreground">
								{row.value}
							</dd>
						</div>
					))}
				</dl>
			</div>
		</section>
	);
};
