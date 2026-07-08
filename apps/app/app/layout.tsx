import { AnalyticsProvider } from "@repo/analytics/provider";
import { DesignSystemProvider } from "@repo/design-system";
import { fonts } from "@repo/design-system/lib/fonts";
import { cookies } from "next/headers";
import { getMessages } from "next-intl/server";
import { MobileBottomBarWrapper } from "@/components/mobile-bottom-bar-wrapper";
import { PerformanceReporter } from "@/components/performance-reporter";
import { I18nProvider } from "@/components/providers/i18n-provider";
import { VersionRefreshBoundary } from "@/components/version-refresh-boundary";
import {
	defaultLocale,
	LOCALE_COOKIE,
	type Locale,
	locales,
} from "@/i18n/routing";
import { getAppVersionTag } from "@/lib/app-version";
import { FingerprintProviderWrapper } from "@/lib/fingerprint-provider";
import { PostHogProvider } from "@/lib/posthog-provider";
import "./styles.css";
import "./journey-editor.css";
import { SpeedInsights } from "@vercel/speed-insights/next";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
	title: {
		default: "Switchbord",
		template: "%s · Switchbord",
	},
	description: "Internal WhatsApp control plane and Charles replacement.",
};

export const dynamic = "force-dynamic";
export const revalidate = 0;

const RootLayout = async ({ children }: { children: ReactNode }) => {
	// Resolve locale from cookie, falling back to default
	const cookieStore = await cookies();
	const localeCookie = cookieStore.get(LOCALE_COOKIE)?.value;
	const locale: Locale =
		localeCookie && locales.includes(localeCookie as Locale)
			? (localeCookie as Locale)
			: defaultLocale;

	// Load messages for the resolved locale
	const messages = await getMessages();
	const appVersionTag = getAppVersionTag();

	return (
		<html lang={locale} suppressHydrationWarning>
			<body className={fonts}>
				<AnalyticsProvider>
					<VersionRefreshBoundary currentVersion={appVersionTag} />
					<DesignSystemProvider
						attribute="class"
						defaultTheme="light"
						enableSystem={false}
					>
						<I18nProvider locale={locale} messages={messages}>
							<PostHogProvider>
								<FingerprintProviderWrapper>
									{children}
								</FingerprintProviderWrapper>
							</PostHogProvider>
							{/*
							 * MobileBottomBarWrapper uses useTranslations("sidebar") so it
							 * MUST be rendered inside the NextIntlClientProvider context.
							 * Keep it inside <I18nProvider> — moving it outside causes every
							 * authenticated page render to throw the opaque
							 * "Error { digest: '3839370421' }" 500 (BORD-post-0.12.2).
							 */}
							<MobileBottomBarWrapper />
						</I18nProvider>
					</DesignSystemProvider>
					{/*
					 * BORD-PERF: client RUM reporter. Mounted inside AnalyticsProvider,
					 * after the app subtree; renders nothing and beacons Web Vitals +
					 * custom inbox timing marks to /api/telemetry/performance.
					 */}
					<PerformanceReporter />
				</AnalyticsProvider>
				<SpeedInsights />
			</body>
		</html>
	);
};

export default RootLayout;
