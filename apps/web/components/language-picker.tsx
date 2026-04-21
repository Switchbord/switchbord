"use client";

import { Globe } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const LOCALE_COOKIE = "SWITCHBORD_LOCALE";

const languageOptions = [
	{ locale: "en", nativeName: "English" },
	{ locale: "it", nativeName: "Italiano" },
	{ locale: "es", nativeName: "Español" },
	{ locale: "de", nativeName: "Deutsch" },
	{ locale: "fr", nativeName: "Français" },
	{ locale: "pt", nativeName: "Português" },
	{ locale: "zh", nativeName: "中文" },
] as const;

type LocaleCode = (typeof languageOptions)[number]["locale"];

function getCurrentLocale(): LocaleCode {
	if (typeof document === "undefined") return "en";
	const match = document.cookie
		.split("; ")
		.find((row) => row.startsWith(`${LOCALE_COOKIE}=`));
	const value = match?.split("=")[1] as LocaleCode | undefined;
	return languageOptions.some((l) => l.locale === value)
		? (value as LocaleCode)
		: "en";
}

export function LanguagePicker() {
	const [open, setOpen] = useState(false);
	const [currentLocale, setCurrentLocale] = useState<LocaleCode>("en");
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

	return (
		<div ref={ref} className="relative">
			<button
				type="button"
				onClick={() => setOpen((v) => !v)}
				className="inline-flex h-9 items-center gap-1.5 rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
				aria-haspopup="listbox"
				aria-expanded={open}
			>
				<Globe className="size-4" />
				<span>{currentOption.nativeName}</span>
			</button>

			{open && (
				<div
					role="listbox"
					className="absolute right-0 top-full z-50 mt-1 w-40 rounded-md border bg-popover p-1 shadow-md"
				>
					{languageOptions.map(({ locale, nativeName }) => (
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
							{nativeName}
						</button>
					))}
				</div>
			)}
		</div>
	);
}
