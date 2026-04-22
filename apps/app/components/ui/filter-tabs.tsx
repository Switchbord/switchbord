"use client";

import { cn } from "@repo/design-system/lib/utils";

export interface FilterTabOption<V extends string = string> {
	readonly label: string;
	readonly value: V;
	readonly count?: number;
}

export interface FilterTabsProps<V extends string = string> {
	value: V;
	onChange: (value: V) => void;
	options: ReadonlyArray<FilterTabOption<V>>;
	className?: string;
	size?: "sm" | "md";
	ariaLabel?: string;
}

export function FilterTabs<V extends string = string>({
	value,
	onChange,
	options,
	className,
	size = "md",
	ariaLabel = "Filter",
}: FilterTabsProps<V>) {
	return (
		<div
			aria-label={ariaLabel}
			className={cn(
				"inline-flex items-center gap-1 rounded-full border bg-muted/40 p-1",
				size === "sm" ? "text-xs" : "text-sm",
				className,
			)}
			role="tablist"
		>
			{options.map((opt) => {
				const active = opt.value === value;
				return (
					<button
						aria-selected={active}
						className={cn(
							"rounded-full px-3 py-1 font-medium transition-colors",
							size === "sm" ? "py-0.5" : "",
							active
								? "bg-background text-foreground shadow-sm"
								: "text-muted-foreground hover:text-foreground",
						)}
						key={opt.value}
						onClick={() => onChange(opt.value)}
						role="tab"
						type="button"
					>
						{opt.label}
						{typeof opt.count === "number" ? (
							<span
								className={cn(
									"ml-2 rounded-full px-1.5 py-0.5 text-[10px]",
									active ? "bg-muted" : "bg-muted/60",
								)}
							>
								{opt.count}
							</span>
						) : null}
					</button>
				);
			})}
		</div>
	);
}
