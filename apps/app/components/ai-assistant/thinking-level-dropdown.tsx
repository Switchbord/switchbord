"use client";

import {
	MODEL_LABEL,
	THINKING_LEVELS,
	type ThinkingLevel,
} from "@repo/ai/src/reasoning";
/**
 * ThinkingLevelDropdown — compact segmented dropdown controlling the
 * reasoning effort sent to OpenRouter. Disabled (with tooltip) when the
 * currently selected model does not support extended thinking.
 */
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "@repo/design-system/components/ui/select";
import {
	Tooltip,
	TooltipContent,
	TooltipProvider,
	TooltipTrigger,
} from "@repo/design-system/components/ui/tooltip";
import { Brain } from "lucide-react";

interface ThinkingLevelDropdownProps {
	value: ThinkingLevel;
	onChange: (level: ThinkingLevel) => void;
	disabled?: boolean;
	supported?: boolean;
}

export function ThinkingLevelDropdown({
	value,
	onChange,
	disabled,
	supported = true,
}: ThinkingLevelDropdownProps) {
	const isDisabled = disabled || !supported;

	const trigger = (
		<SelectTrigger
			size="sm"
			className="h-8 w-[120px] text-xs"
			disabled={isDisabled}
			aria-label="Thinking level"
		>
			<Brain className="size-3.5 shrink-0 text-muted-foreground" />
			<SelectValue placeholder="Thinking" />
		</SelectTrigger>
	);

	const select = (
		<Select
			value={value}
			onValueChange={(v) => onChange(v as ThinkingLevel)}
			disabled={isDisabled}
		>
			{trigger}
			<SelectContent align="end">
				{THINKING_LEVELS.map((lvl) => (
					<SelectItem key={lvl} value={lvl} className="text-xs">
						{MODEL_LABEL[lvl]}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);

	if (!supported) {
		return (
			<TooltipProvider delayDuration={200}>
				<Tooltip>
					<TooltipTrigger asChild>
						{/* Radix Select can't wrap inside TooltipTrigger cleanly; show
						    trigger-only when not supported and the whole control is inert. */}
						<span className="inline-block">{select}</span>
					</TooltipTrigger>
					<TooltipContent side="bottom" className="text-xs">
						This model does not support extended thinking.
					</TooltipContent>
				</Tooltip>
			</TooltipProvider>
		);
	}

	return select;
}
