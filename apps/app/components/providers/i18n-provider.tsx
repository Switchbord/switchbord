"use client";

import { type AbstractIntlMessages, NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { timeZone } from "@/i18n/routing";

interface I18nProviderProps {
	readonly locale: string;
	readonly messages: AbstractIntlMessages;
	readonly children: ReactNode;
}

/**
 * Wraps the app with NextIntlClientProvider so that `useTranslations()`
 * works in any client component below the provider tree. A client-side
 * provider does not inherit the request config, so the time zone is passed
 * here too.
 */
export function I18nProvider({
	locale,
	messages,
	children,
}: I18nProviderProps) {
	return (
		<NextIntlClientProvider
			locale={locale}
			messages={messages}
			timeZone={timeZone}
		>
			{children}
		</NextIntlClientProvider>
	);
}
