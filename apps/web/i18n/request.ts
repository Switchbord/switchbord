/**
 * next-intl request configuration for the marketing site.
 */
import { getRequestConfig } from "next-intl/server";
import { defaultLocale, isLocale, type Locale, timeZone } from "./routing";

export default getRequestConfig(async ({ requestLocale }) => {
	let locale: Locale = defaultLocale;

	try {
		const resolved = await requestLocale;
		if (isLocale(resolved)) {
			locale = resolved;
		}
	} catch {
		// Fall back to default locale.
	}

	return {
		locale,
		timeZone,
		messages: (await import(`../messages/${locale}.json`)).default,
	};
});
