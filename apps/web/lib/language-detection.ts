import {
	defaultLocale,
	isLocale,
	LOCALE_COOKIE,
	type Locale,
} from "@/i18n/routing";

const parseCookieHeader = (cookieHeader?: string) => {
	if (!cookieHeader) {
		return new Map<string, string>();
	}

	return new Map(
		cookieHeader
			.split(";")
			.map((entry) => entry.trim())
			.filter(Boolean)
			.map((entry) => {
				const [name, ...valueParts] = entry.split("=");
				return [name, decodeURIComponent(valueParts.join("="))] as const;
			}),
	);
};

const normalizeLocale = (value?: string | null): Locale | null => {
	const normalized = value?.split("-")[0]?.toLowerCase();
	return isLocale(normalized) ? normalized : null;
};

export const resolveLocaleServer = ({
	cookieHeader,
	acceptLanguage,
}: {
	cookieHeader?: string;
	acceptLanguage?: string;
}): Locale => {
	const cookies = parseCookieHeader(cookieHeader);
	const cookieLocale = normalizeLocale(cookies.get(LOCALE_COOKIE));
	if (cookieLocale) {
		return cookieLocale;
	}

	const accepted = acceptLanguage
		?.split(",")
		.map((part) => part.split(";")[0]?.trim())
		.map(normalizeLocale)
		.find((locale): locale is Locale => Boolean(locale));

	return accepted ?? defaultLocale;
};
