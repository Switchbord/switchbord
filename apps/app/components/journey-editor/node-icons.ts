"use client";

import { cn } from "@repo/design-system/lib/utils";
import type { JOURNEY_NODE_META, JourneyNodeType } from "@repo/domain";
import type { LucideIcon } from "lucide-react";
import {
	ArchiveIcon,
	BotIcon,
	ClockIcon,
	ExternalLinkIcon,
	FlagIcon,
	GitBranchIcon,
	HandIcon,
	HourglassIcon,
	MessageSquareIcon,
	MessageSquareReplyIcon,
	SendIcon,
	SplitIcon,
	TagIcon,
	UserCog2Icon,
	ZapIcon,
} from "lucide-react";

export const NODE_ICONS: Record<JourneyNodeType, LucideIcon> = {
	trigger: ZapIcon,
	condition: GitBranchIcon,
	wait: ClockIcon,
	send_text: MessageSquareIcon,
	send_template: SendIcon,
	send_flow: SplitIcon,
	send_interactive: MessageSquareReplyIcon,
	send_url_button: ExternalLinkIcon,
	wait_for_reply: HourglassIcon,
	tag: TagIcon,
	set_attribute: UserCog2Icon,
	handoff: HandIcon,
	archive_conversation: ArchiveIcon,
	end: FlagIcon,
};

// Kept as a fallback to keep the palette from blowing up if a new kind is
// introduced without updating the map above.
export const FallbackIcon = BotIcon;

export const ACCENT_BG: Record<
	(typeof JOURNEY_NODE_META)[JourneyNodeType]["accent"],
	string
> = {
	emerald: "bg-emerald-500 dark:bg-emerald-600",
	amber: "bg-amber-500 dark:bg-amber-600",
	blue: "bg-sky-500 dark:bg-sky-600",
	purple: "bg-violet-500 dark:bg-violet-600",
	orange: "bg-orange-500 dark:bg-orange-600",
	neutral: "bg-slate-500 dark:bg-slate-600",
};

export const ACCENT_FG: Record<
	(typeof JOURNEY_NODE_META)[JourneyNodeType]["accent"],
	string
> = {
	emerald: "text-emerald-600 dark:text-emerald-400",
	amber: "text-amber-600 dark:text-amber-400",
	blue: "text-sky-600 dark:text-sky-400",
	purple: "text-violet-600 dark:text-violet-400",
	orange: "text-orange-600 dark:text-orange-400",
	neutral: "text-slate-600 dark:text-slate-400",
};

export const accentCardBorder = (
	_accent: (typeof JOURNEY_NODE_META)[JourneyNodeType]["accent"],
	selected?: boolean,
) =>
	cn(
		"ring-1 ring-border/70",
		selected && "ring-2 ring-primary",
		selected ? "shadow-lg" : "shadow-sm",
	);
