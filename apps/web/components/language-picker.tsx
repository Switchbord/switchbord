"use client";

import { Globe } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { LOCALE_COOKIE, type Locale, locales } from "@/i18n/routing";

const languageOptions = [
	{ locale: "en", labelKey: "english" },
	{ locale: "it", labelKey: "italian" },
	{ locale: "es", labelKey: "spanish" },
	{ locale: "de", labelKey: "german" },
	{ locale: "fr", labelKey: "french" },
	{ locale: "pt", labelKey: "portuguese" },
	{ locale: "zh", labelKey: "chinese" },
] as const satisfies readonly { locale: Locale; labelKey: keyof Messages }[];

type Messages = {
	switchLanguage: string;
	english: string;
	italian: string;
	spanish: string;
	german: string;
	french: string;
	portuguese: string;
	chinese: string;
};

type LocaleCode = Locale;

function getCurrentLocale(): LocaleCode {
	if (typeof document === "undefined") return "en";
	const match = document.cookie
		.split("; ")
		.find((row) => row.startsWith(`${LOCALE_COOKIE}=`));
	const value = match?.split("=")[1] as LocaleCode | undefined;
	return locales.includes(value as LocaleCode) ? (value as LocaleCode) : "en";
}

export function LanguagePicker() {
	const t = useTranslations("language") as (key: keyof Messages) => string;
	const runtimeLocale = useLocale() as LocaleCode;
	const [open, setOpen] = useState(false);
	const [currentLocale, setCurrentLocale] = useState<LocaleCode>(runtimeLocale);
	const ref = useRef<HTMLDivElement>(null);

	useEffect(() => {
		setCurrentLocale(getCurrentLocale());
	}, []);

	// Close on outside click
	useEffect(() => {
		function handleClick(e: MouseEvent) {
			if (ref.current && !ref.current.contains(e.target as Node)) {
				setOpen(false);
			}
		}
		document.addEventListener("mousedown", handleClick);
		return () => document.removeEventListener("mousedown", handleClick);
	}, []);

	const handleSelect = (locale: LocaleCode) => {
		if (locale === currentLocale) {
			setOpen(false);
			return;
		}
		// biome-ignore lint/suspicious/noDocumentCookie: cookie needed for locale persistence
		document.cookie = `${LOCALE_COOKIE}=${locale};path=/;sameSite=lax;max-age=${60 * 60 * 24 * 365}`;
		setCurrentLocale(locale);
		setOpen(false);
		window.location.reload();
	};

	const currentOption =
		languageOptions.find((l) => l.locale === currentLocale) ??
		languageOptions[0];
	const currentLabel = t(currentOption.labelKey);

	return (
		<div ref={ref} className="relative">
			<button
				type="button"
				onClick={() => setOpen((v) => !v)}
				className="inline-flex h-9 items-center gap-1.5 rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
				aria-haspopup="listbox"
				aria-expanded={open}
				aria-label={t("switchLanguage")}
			>
				<Globe className="size-4" />
				<span>{currentLabel}</span>
			</button>

			{open && (
				<div
					role="listbox"
					className="absolute right-0 top-full z-50 mt-1 w-40 rounded-md border bg-popover p-1 shadow-md"
				>
					{languageOptions.map(({ locale, labelKey }) => (
						<button
							key={locale}
							type="button"
							role="option"
							aria-selected={locale === currentLocale}
							onClick={() => handleSelect(locale)}
							className={`w-full rounded-sm px-3 py-1.5 text-left text-sm transition-colors hover:bg-accent hover:text-accent-foreground ${
								locale === currentLocale
									? "font-medium text-foreground"
									: "text-muted-foreground"
							}`}
						>
							{t(labelKey)}
						</button>
					))}
				</div>
			)}
		</div>
	);
}
