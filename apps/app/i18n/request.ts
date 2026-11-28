/**
 * next-intl request configuration.
 *
 * Loads messages for the detected locale and provides them
 * to the NextIntlClientProvider via getRequestConfig().
 */

import { getRequestConfig } from "next-intl/server";
import { defaultLocale, type Locale, locales, timeZone } from "./routing";

export default getRequestConfig(async ({ requestLocale }) => {
	let locale: Locale = defaultLocale;

	try {
		const resolved = await requestLocale;
		if (resolved && locales.includes(resolved as Locale)) {
			locale = resolved as Locale;
		}
	} catch {
		// Fall back to default
	}

	return {
		locale,
		timeZone,
		messages: (await import(`../messages/${locale}.json`)).default,
	};
});
