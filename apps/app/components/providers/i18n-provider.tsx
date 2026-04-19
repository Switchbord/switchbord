"use client";

import { NextIntlClientProvider } from "next-intl";
import { type AbstractIntlMessages } from "next-intl";
import type { ReactNode } from "react";

interface I18nProviderProps {
	readonly locale: string;
	readonly messages: AbstractIntlMessages;
	readonly children: ReactNode;
}

/**
 * Wraps the app with NextIntlClientProvider so that `useTranslations()`
 * works in any client component below the provider tree.
 */
export function I18nProvider({ locale, messages, children }: I18nProviderProps) {
	return (
		<NextIntlClientProvider locale={locale} messages={messages}>
			{children}
		</NextIntlClientProvider>
	);
}
