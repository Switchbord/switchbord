const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export interface FormatInboxActivityTimestampOptions {
	readonly now?: number;
	readonly locale?: string;
}

export const formatInboxActivityTimestamp = (
	input: Date | string | number,
	options: FormatInboxActivityTimestampOptions = {},
): string => {
	const date =
		typeof input === "string" || typeof input === "number"
			? new Date(input)
			: input;
	if (Number.isNaN(date.getTime())) return "";

	const now = options.now ?? Date.now();
	const diff = Math.max(0, now - date.getTime());
	if (diff < HOUR_MS) return `${Math.max(1, Math.floor(diff / MINUTE_MS))}m`;
	if (diff < DAY_MS) return `${Math.floor(diff / HOUR_MS)}h`;

	return date.toLocaleDateString(options.locale, {
		month: "short",
		day: "numeric",
	});
};
