// Browser-safe helpers shared by the WhatsApp channel settings sections
// (components/settings-channel*.tsx). No server imports.

import { isRegistrableChannel } from "./channel-registration-view";

const PLACEHOLDER_IDS = new Set([
	"12345",
	"123456123",
	"default-phone",
	"pnid-live-1",
	"waba-default",
	"waba-1",
	"waba-test-live",
	"0",
	"",
]);

/** True for empty values and the seeded placeholder identifiers. */
export const isPlaceholder = (value: string | undefined | null): boolean => {
	if (!value) return true;
	return PLACEHOLDER_IDS.has(value);
};

/** A Meta Graph object id (phone number id, WABA id). */
export const isRealMetaId = (value: string | undefined | null): boolean =>
	typeof value === "string" && /^\d+$/.test(value.trim());

/**
 * A saved, usable Meta id: numeric and not one of the seeded placeholders
 * (some of those, like "12345", are numeric). Every live check on the page
 * uses this one rule, so none of them waits for a read that never starts.
 */
export const isConfiguredMetaId = (value: string | undefined | null): boolean =>
	isRealMetaId(value) && !isPlaceholder(value);

/** The numbers list renders a registration panel (and so a status) for it. */
export const rendersRegistrationPanel = (channel: {
	readonly provider?: string | null;
	readonly phoneNumberId?: string | null;
}): boolean =>
	isRegistrableChannel(channel) && !isPlaceholder(channel.phoneNumberId);

export const maskId = (value: string): string => {
	if (!value || value.length < 9) return "••••••••";
	return `${value.slice(0, 4)}••••${value.slice(-4)}`;
};

export const formatOptionalValue = (
	value: string | undefined | null,
	fallback: string,
): string => {
	if (!value || isPlaceholder(value)) return fallback;
	return value;
};

export type QualityLevel = "high" | "medium" | "low";

/**
 * Meta's phone quality rating (GREEN / YELLOW / RED). Anything else (UNKNOWN,
 * NA, missing) is not a rating, so callers hide the field instead of showing
 * a guessed value.
 */
export const normalizeQualityRating = (
	rating: string | null | undefined,
): QualityLevel | null => {
	switch (rating?.trim().toUpperCase()) {
		case "GREEN":
			return "high";
		case "YELLOW":
			return "medium";
		case "RED":
			return "low";
		default:
			return null;
	}
};

export const qualityTone = (level: QualityLevel): string => {
	if (level === "high") return "text-emerald-600 dark:text-emerald-400";
	if (level === "medium") return "text-amber-600 dark:text-amber-400";
	return "text-red-600 dark:text-red-400";
};

/** Meta's `throughput.level` (STANDARD / HIGH); null when not reported. */
export const normalizeThroughputLevel = (
	level: string | null | undefined,
): "standard" | "high" | null => {
	switch (level?.trim().toUpperCase()) {
		case "STANDARD":
			return "standard";
		case "HIGH":
			return "high";
		default:
			return null;
	}
};

/** Registration status key the inventory rows report under. */
export const channelRegistrationKey = (channel: {
	readonly id: string;
	readonly phoneNumberId?: string | null;
	readonly wabaId?: string | null;
}) => `${channel.id}:${channel.phoneNumberId ?? ""}:${channel.wabaId ?? ""}`;
