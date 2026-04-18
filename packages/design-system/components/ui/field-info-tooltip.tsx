"use client";

import * as React from "react";
import { InfoIcon } from "lucide-react";
import {
	Tooltip,
	TooltipContent,
	TooltipTrigger,
} from "./tooltip";

export function FieldInfoTooltip({ children }: { children: React.ReactNode }) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<button
					type="button"
					className="inline-flex items-center justify-center size-4 rounded-full text-muted-foreground hover:text-foreground transition-colors"
				>
					<InfoIcon className="size-3" />
					<span className="sr-only">Field information</span>
				</button>
			</TooltipTrigger>
			<TooltipContent className="max-w-xs text-sm">{children}</TooltipContent>
		</Tooltip>
	);
}
