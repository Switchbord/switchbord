"use client";

import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@repo/design-system/components/ui/dropdown-menu";
import { CheckIcon, LanguagesIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { LOCALE_COOKIE, type Locale } from "@/i18n/routing";

const languageOptions: ReadonlyArray<{
	readonly locale: Locale;
	readonly flag: string;
	readonly labelKey: "language.english" | "language.italian";
}> = [
	{ locale: "en", flag: "🇬🇧", labelKey: "language.english" },
	{ locale: "it", flag: "🇮🇹", labelKey: "language.italian" },
];

interface LanguageSwitcherProps {
	readonly currentLocale: Locale;
}

export function LanguageSwitcher({ currentLocale }: LanguageSwitcherProps) {
	const router = useRouter();
	const t = useTranslations();

	const handleChange = async (locale: Locale) => {
		if (locale === currentLocale) return;

		// Persist choice in cookie
		// biome-ignore lint/suspicious/noDocumentCookie: cookie needed for locale persistence
		document.cookie = `${LOCALE_COOKIE}=${locale};path=/;sameSite=lax;secure;max-age=${60 * 60 * 24 * 365}`;

		// Refresh the page so server components pick up the new locale
		router.refresh();
	};

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<button
					type="button"
					className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm text-sidebar-foreground/70 transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-foreground"
				>
					<LanguagesIcon className="size-4" />
					<span className="truncate">
						{languageOptions.find((l) => l.locale === currentLocale)?.flag}{" "}
						{t(
							languageOptions.find((l) => l.locale === currentLocale)
								?.labelKey ?? "language.english",
						)}
					</span>
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="start" side="top" className="w-48">
				{languageOptions.map(({ locale, flag, labelKey }) => (
					<DropdownMenuItem
						key={locale}
						onSelect={() => handleChange(locale)}
						className="flex items-center justify-between"
					>
						<span>
							{flag} {t(labelKey)}
						</span>
						{locale === currentLocale && <CheckIcon className="size-4" />}
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
