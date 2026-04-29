import { DesignSystemProvider } from "@repo/design-system";
import { fonts } from "@repo/design-system/lib/fonts";
import { cookies } from "next/headers";
import { getMessages } from "next-intl/server";
import { MobileBottomBarWrapper } from "@/components/mobile-bottom-bar-wrapper";
import { I18nProvider } from "@/components/providers/i18n-provider";
import {
	defaultLocale,
	LOCALE_COOKIE,
	type Locale,
	locales,
} from "@/i18n/routing";
import { FingerprintProviderWrapper } from "@/lib/fingerprint-provider";
import { PostHogProvider } from "@/lib/posthog-provider";
import "./styles.css";
import "./journey-editor.css";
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
	console.log("[root-layout] entry");
	const cookieStore = await cookies();
	const localeCookie = cookieStore.get(LOCALE_COOKIE)?.value;
	const locale: Locale =
		localeCookie && locales.includes(localeCookie as Locale)
			? (localeCookie as Locale)
			: defaultLocale;

	let messages: Awaited<ReturnType<typeof getMessages>>;
	try {
		messages = await getMessages();
		console.log(
			"[root-layout] getMessages ok locale=",
			locale,
			"keys=",
			Object.keys(messages ?? {}).length,
		);
	} catch (error) {
		console.error("[root-layout] getMessages failed:", {
			locale,
			message: error instanceof Error ? error.message : String(error),
			stack: error instanceof Error ? error.stack : undefined,
		});
		throw error;
	}

	return (
		<html lang={locale} suppressHydrationWarning>
			<body className={fonts}>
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
					</I18nProvider>
					<MobileBottomBarWrapper />
				</DesignSystemProvider>
			</body>
		</html>
	);
};

export default RootLayout;
