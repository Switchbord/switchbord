"use client";

import {
	Avatar,
	AvatarFallback,
	AvatarImage,
} from "@repo/design-system/components/ui/avatar";
import { cn } from "@repo/design-system/lib/utils";

// Tailwind palette for deterministic colour-hashed initials fallback.
// Meta's WhatsApp Cloud API does not expose end-user profile pictures via
// webhooks, so this fallback is the default render unless an operator has
// uploaded an override.
const PALETTE = [
	"bg-red-500 text-white",
	"bg-orange-500 text-white",
	"bg-amber-500 text-black",
	"bg-yellow-500 text-black",
	"bg-lime-500 text-black",
	"bg-green-500 text-white",
	"bg-emerald-500 text-white",
	"bg-teal-500 text-white",
	"bg-cyan-500 text-black",
	"bg-sky-500 text-white",
	"bg-blue-500 text-white",
	"bg-indigo-500 text-white",
	"bg-violet-500 text-white",
	"bg-purple-500 text-white",
	"bg-fuchsia-500 text-white",
	"bg-pink-500 text-white",
	"bg-rose-500 text-white",
];

function hashString(input: string): number {
	let hash = 0;
	for (let i = 0; i < input.length; i++) {
		hash = (hash << 5) - hash + input.charCodeAt(i);
		hash |= 0;
	}
	return Math.abs(hash);
}

function initialsFrom(
	name?: string | null,
	fallbackSeed?: string | null,
): string {
	if (name?.trim()) {
		const parts = name.trim().split(/\s+/);
		if (parts.length >= 2) {
			return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
		}
		return parts[0].slice(0, 2).toUpperCase();
	}
	if (fallbackSeed && fallbackSeed.length >= 2) {
		return fallbackSeed.slice(-2).toUpperCase();
	}
	return "?";
}

const SIZES = {
	xs: "size-6 text-[10px]",
	sm: "size-8 text-xs",
	md: "size-10 text-sm",
	lg: "size-16 text-xl",
} as const;

export type ContactAvatarSize = keyof typeof SIZES;

export type ContactAvatarProps = {
	name?: string | null;
	waId?: string | null;
	phoneE164?: string | null;
	avatarUrl?: string | null;
	size?: ContactAvatarSize;
	className?: string;
};

export function ContactAvatar({
	name,
	waId,
	phoneE164,
	avatarUrl,
	size = "sm",
	className,
}: ContactAvatarProps) {
	const seed = waId ?? phoneE164 ?? name ?? "unknown";
	const paletteClass = PALETTE[hashString(seed) % PALETTE.length];
	const initials = initialsFrom(name, waId ?? phoneE164);
	return (
		<Avatar className={cn(SIZES[size], className)}>
			{avatarUrl ? (
				<AvatarImage src={avatarUrl} alt={name ?? "Contact"} />
			) : null}
			<AvatarFallback className={cn(paletteClass, "font-medium")}>
				{initials}
			</AvatarFallback>
		</Avatar>
	);
}
