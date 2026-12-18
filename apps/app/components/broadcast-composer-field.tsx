import { Label } from "@repo/design-system/components/ui/label";
import { type ComponentProps, useId } from "react";

/** A native menu keeps keyboard typeahead and the mobile OS picker. */
export function Choice({
	label,
	...props
}: { label: string } & ComponentProps<"select">) {
	const id = useId();
	return (
		<div className="grid min-w-0 gap-1.5">
			<Label htmlFor={id}>{label}</Label>
			<select
				className="h-9 w-full min-w-0 truncate rounded-md border border-input bg-background px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-50"
				id={id}
				{...props}
			/>
		</div>
	);
}
