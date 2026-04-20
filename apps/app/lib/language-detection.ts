/**
 * Language detection utilities for fingerprint-based locale resolution.
 *
 * Priority order:
 *   1. Cookie (explicit user preference)
 *   2. Accept-Language header (server-side browser fingerprint)
 *   3. navigator.language (client-side browser fingerprint)
 *   4. Default locale (en)
 */

import {
	defaultLocale,
	LOCALE_COOKIE,
	type Locale,
	locales,
} from "@/i18n/routing";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Normalise a locale tag to our short form (e.g. "en-US" → "en").
 */
const normalizeLocale = (tag: string): string =>
	tag.split("-")[0].toLowerCase();

/**
 * Find the best matching locale from our supported list.
 * Returns the default locale if nothing matches.
 */
const findBestMatch = (candidates: readonly string[]): Locale => {
	for (const candidate of candidates) {
		const normalized = normalizeLocale(candidate);
		if (locales.includes(normalized as Locale)) {
			return normalized as Locale;
		}
	}
	return defaultLocale;
};

// ---------------------------------------------------------------------------
// Server-side detectors
// ---------------------------------------------------------------------------

/**
 * Detect locale from a cookie string (server-side).
 *
 * Pass the raw value of the `Cookie` header — the function will
 * extract the relevant entry automatically.
 */
export const detectLanguageFromCookie = (
	cookieHeader: string,
): Locale | null => {
	const match = cookieHeader
		.split(";")
		.map((pair) => pair.trim())
		.find((pair) => pair.startsWith(`${LOCALE_COOKIE}=`));

	if (!match) return null;

	const value = match.split("=").slice(1).join("=").trim();
	const normalized = normalizeLocale(value);

	return locales.includes(normalized as Locale) ? (normalized as Locale) : null;
};

/**
 * Detect locale from the `Accept-Language` header (server-side).
 *
 * Parses quality values and returns the best match from our supported locales.
 */
export const detectLanguageFromHeaders = (headers: {
	acceptLanguage?: string;
}): Locale => {
	const acceptLanguage = headers.acceptLanguage;
	if (!acceptLanguage) return defaultLocale;

	try {
		// Parse Accept-Language header: "en-US,en;q=0.9,it;q=0.8"
		const candidates = acceptLanguage
			.split(",")
			.map((part) => {
				const [tag, quality] = part.trim().split(";q=");
				return {
					tag: tag.trim(),
					quality: quality ? Number.parseFloat(quality) : 1,
				};
			})
			.sort((a, b) => b.quality - a.quality)
			.map((entry) => entry.tag);

		return findBestMatch(candidates);
	} catch {
		return defaultLocale;
	}
};

// ---------------------------------------------------------------------------
// Client-side detector
// ---------------------------------------------------------------------------

/**
 * Detect locale from the browser's `navigator.language` (client-side).
 */
export const detectLanguageFromBrowser = (): Locale => {
	if (typeof navigator === "undefined") return defaultLocale;

	const languages = navigator.languages?.length
		? Array.from(navigator.languages)
		: navigator.language
			? [navigator.language]
			: [];

	return findBestMatch(languages);
};

// ---------------------------------------------------------------------------
// Combined resolver
// ---------------------------------------------------------------------------

/**
 * Resolve the effective locale on the server, respecting the priority chain.
 */
export const resolveLocaleServer = (request: {
	cookieHeader?: string;
	acceptLanguage?: string;
}): Locale => {
	// 1. Cookie
	if (request.cookieHeader) {
		const fromCookie = detectLanguageFromCookie(request.cookieHeader);
		if (fromCookie) return fromCookie;
	}

	// 2. Accept-Language header
	return detectLanguageFromHeaders({
		acceptLanguage: request.acceptLanguage,
	});
};

/**
 * Resolve the effective locale on the client, respecting the priority chain.
 */
export const resolveLocaleClient = (): Locale => {
	// 1. Cookie (check document.cookie)
	if (typeof document !== "undefined") {
		const fromCookie = detectLanguageFromCookie(document.cookie);
		if (fromCookie) return fromCookie;
	}

	// 2. Browser language
	return detectLanguageFromBrowser();
};
