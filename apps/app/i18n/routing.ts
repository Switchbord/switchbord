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

/**
 * Time zone for next-intl. The app formats no dates through next-intl (no
 * `useFormatter()` and no ICU date arguments in the catalogues), so this
 * changes no output. Without it, next-intl logs an ENVIRONMENT_FALLBACK error
 * on the first server render of each instance, and a future next-intl date
 * could render differently on the server and in the browser.
 */
export const timeZone = "UTC";
