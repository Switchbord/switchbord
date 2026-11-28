/**
 * i18n routing configuration for the marketing site.
 *
 * Keep public marketing URLs stable by using a cookie-based locale strategy
 * rather than path prefixes. This mirrors apps/app.
 */
export const locales = ["en", "it", "es", "de", "fr", "pt", "zh"] as const;
export type Locale = (typeof locales)[number];

export const defaultLocale: Locale = "en";

/** Cookie name used to persist the user's language preference. */
export const LOCALE_COOKIE = "SWITCHBORD_LOCALE";

export const isLocale = (value: string | undefined | null): value is Locale =>
	locales.includes(value as Locale);

/**
 * Time zone for next-intl. The site formats no dates through next-intl (no
 * `useFormatter()` and no ICU date arguments in the catalogues), so this
 * changes no output. Without it, next-intl logs an ENVIRONMENT_FALLBACK error
 * on the first server render of each instance, and a future next-intl date
 * could render differently on the server and in the browser. Mirrors apps/app.
 */
export const timeZone = "UTC";
