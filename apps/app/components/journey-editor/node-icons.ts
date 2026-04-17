"use client";

import type { JourneyNodeType } from "@repo/domain";
import { JOURNEY_NODE_META } from "@repo/domain";
import { cn } from "@repo/design-system/lib/utils";
import {
	BotIcon,
	ClockIcon,
	FlagIcon,
	GitBranchIcon,
	HandIcon,
	SendIcon,
	SplitIcon,
	TagIcon,
	UserCog2Icon,
	ZapIcon,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

export const NODE_ICONS: Record<JourneyNodeType, LucideIcon> = {
	trigger: ZapIcon,
	condition: GitBranchIcon,
	wait: ClockIcon,
	send_template: SendIcon,
	send_flow: SplitIcon,
	tag: TagIcon,
	set_attribute: UserCog2Icon,
	handoff: HandIcon,
	end: FlagIcon,
};

// Kept as a fallback to keep the palette from blowing up if a new kind is
// introduced without updating the map above.
export const FallbackIcon = BotIcon;

export const ACCENT_BG: Record<
	(typeof JOURNEY_NODE_META)[JourneyNodeType]["accent"],
	string
> = {
	emerald: "bg-emerald-500",
	amber: "bg-amber-500",
	blue: "bg-sky-500",
	purple: "bg-violet-500",
	orange: "bg-orange-500",
	neutral: "bg-slate-500",
};

export const ACCENT_FG: Record<
	(typeof JOURNEY_NODE_META)[JourneyNodeType]["accent"],
	string
> = {
	emerald: "text-emerald-600",
	amber: "text-amber-600",
	blue: "text-sky-600",
	purple: "text-violet-600",
	orange: "text-orange-600",
	neutral: "text-slate-600",
};

export const accentCardBorder = (
	accent: (typeof JOURNEY_NODE_META)[JourneyNodeType]["accent"],
	selected?: boolean,
) =>
	cn(
		"ring-1 ring-border/70",
		selected && "ring-2 ring-primary",
		selected ? "shadow-lg" : "shadow-sm",
	);
