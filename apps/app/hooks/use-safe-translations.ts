"use client";

import { useTranslations } from "next-intl";

/**
 * Translator function shape returned by {@link useSafeTranslations}.
 * Mirrors the call signature of next-intl's translator closely enough
 * for layout-chrome usage (string keys + optional interpolation values).
 */
type SafeTranslator = (
	key: string,
	values?: Record<string, string | number | Date>,
) => string;

interface SafeTranslationsResult {
	/** Translator — real next-intl translator when context exists, fallback otherwise. */
	t: SafeTranslator;
	/** True when NextIntlClientProvider context was found. */
	intlReady: boolean;
}

/**
 * Humanizes the last segment of a translation key so missing-provider
 * renders show something legible instead of crashing:
 * "sidebar.inbox" -> "inbox", "sidebar.mobileNavigation" -> "mobile navigation".
 */
const fallbackTranslate: SafeTranslator = (key) => {
	const lastSegment = key.split(".").at(-1) ?? key;
	return lastSegment
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.replace(/[_-]+/g, " ")
		.toLowerCase();
};

/**
 * Safe wrapper around next-intl's `useTranslations` (BORD-462).
 *
 * If a component using this hook is ever rendered outside
 * `NextIntlClientProvider`, it degrades to a humanized-key fallback
 * translator instead of throwing and 500ing the whole page (the
 * "Error { digest: '3839370421' }" incident).
 *
 * Why try/catch around a hook is safe here: next-intl's
 * `useTranslations` resolves context via `useContext(IntlContext)` and
 * throws *synchronously* when the context is missing — before any
 * stateful hooks (`useMemo` etc.) are registered (verified against
 * use-intl@4.9.1 `dist/esm/development/react.js`). `useContext` itself
 * carries no hook state, and provider presence cannot flip within a
 * mounted tree, so the hook order stays render-stable.
 */
export const useSafeTranslations = (
	namespace?: string,
): SafeTranslationsResult => {
	try {
		// biome-ignore lint/correctness/useHookAtTopLevel: useTranslations throws synchronously via useContext (stateless) before registering any stateful hooks when the provider is missing (verified in use-intl@4.9.1), and provider presence cannot flip within a mounted tree — hook order stays render-stable.
		const t = useTranslations(namespace);
		return { t: t as SafeTranslator, intlReady: true };
	} catch {
		return { t: fallbackTranslate, intlReady: false };
	}
};
