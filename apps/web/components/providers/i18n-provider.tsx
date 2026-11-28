"use client";

import type { AbstractIntlMessages } from "next-intl";
import { NextIntlClientProvider } from "next-intl";
import type { ReactNode } from "react";
import { type Locale, timeZone } from "@/i18n/routing";

type I18nProviderProps = {
	children: ReactNode;
	locale: Locale;
	messages: AbstractIntlMessages;
};

/** A client-side provider does not inherit the request config's time zone. */
export const I18nProvider = ({
	children,
	locale,
	messages,
}: I18nProviderProps) => (
	<NextIntlClientProvider
		locale={locale}
		messages={messages}
		timeZone={timeZone}
	>
		{children}
	</NextIntlClientProvider>
);
