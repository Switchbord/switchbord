/**
 * i18n routing configuration for next-intl.
 *
 * We use a cookie-based locale strategy (no URL prefixes) so that
 * routes stay stable regardless of the active language.
 */

export const locales = ["en", "it", "es", "de", "fr", "pt", "zh"] as const;
export type Locale = (typeof locales)[number];

export const defaultLocale: Locale = "en";

/** Cookie name used to persist the user's language preference. */
export const LOCALE_COOKIE = "SWITCHBORD_LOCALE";
