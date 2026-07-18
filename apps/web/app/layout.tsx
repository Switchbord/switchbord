import { DesignSystemProvider } from "@repo/design-system";
import { fonts } from "@repo/design-system/lib/fonts";
import { Aleo, VT323 } from "next/font/google";
import { cookies, headers } from "next/headers";
import { getMessages, getTranslations } from "next-intl/server";
import "./styles.css";
import { cn } from "@repo/design-system/lib/utils";
import type { Metadata } from "next";
import Script from "next/script";
import type { ReactNode } from "react";
import { I18nProvider } from "@/components/providers/i18n-provider";
import {
	defaultLocale,
	isLocale,
	LOCALE_COOKIE,
	type Locale,
} from "@/i18n/routing";

/* Web-only display + terminal faces. Body stays IBM Plex Sans (design-system).
   Aleo carries headlines (editorial slab); VT323 carries ASCII/eyebrow/tick
   accents. Both are loaded once at the root so there is no FOUT/CLS. */
const aleo = Aleo({
	subsets: ["latin"],
	weight: ["300", "400"],
	variable: "--font-display",
	display: "swap",
});
const vt323 = VT323({
	subsets: ["latin"],
	weight: "400",
	variable: "--font-terminal",
	display: "swap",
});

const META_PIXEL_ID = "1027827489567428";

const resolveLayoutLocale = async (): Promise<Locale> => {
	const cookieStore = await cookies();
	const cookieLocale = cookieStore.get(LOCALE_COOKIE)?.value;
	if (isLocale(cookieLocale)) {
		return cookieLocale;
	}

	const headerLocale = (await headers()).get("x-next-intl-locale");
	return isLocale(headerLocale) ? headerLocale : defaultLocale;
};

export const generateMetadata = async (): Promise<Metadata> => {
	const t = await getTranslations("metadata.root");
	const description = t("description");
	return {
		title: t("title"),
		description,
		openGraph: {
			title: t("title"),
			description,
			url: "https://switchbord.ai",
			siteName: "Switchbord",
			images: [
				{
					url: "https://switchbord.ai/og.png",
					width: 1200,
					height: 630,
					alt: t("ogAlt"),
				},
			],
			type: "website",
		},
		twitter: {
			card: "summary_large_image",
			title: t("title"),
			description,
			images: ["https://switchbord.ai/og.png"],
		},
		alternates: {
			canonical: "https://switchbord.ai",
			languages: {
				en: "https://switchbord.ai",
				it: "https://switchbord.ai",
				es: "https://switchbord.ai",
				de: "https://switchbord.ai",
				fr: "https://switchbord.ai",
				pt: "https://switchbord.ai",
				zh: "https://switchbord.ai",
				"x-default": "https://switchbord.ai",
			},
		},
	};
};

const WebLayout = async ({ children }: { children: ReactNode }) => {
	const locale = await resolveLayoutLocale();
	const messages = await getMessages();

	return (
		<html lang={locale} suppressHydrationWarning>
			<head>
				{/* Meta Pixel — noscript fallback */}
				<noscript>
					{/* biome-ignore lint/a11y/useAltText: Meta Pixel 1×1 tracking pixel, no meaningful alt */}
					{/* biome-ignore lint/performance/noImgElement: tracking pixel must be bare <img>, not next/image */}
					<img
						height="1"
						width="1"
						style={{ display: "none" }}
						src={`https://www.facebook.com/tr?id=${META_PIXEL_ID}&ev=PageView&noscript=1`}
					/>
				</noscript>
				<link
					rel="alternate"
					type="application/rss+xml"
					title="Switchbord Changelog"
					href="/changelog/feed.xml"
				/>
			</head>
			<body className={cn(fonts, aleo.variable, vt323.variable)}>
				<DesignSystemProvider
					attribute="class"
					defaultTheme="light"
					enableSystem={false}
				>
					<I18nProvider locale={locale} messages={messages}>
						{children}
					</I18nProvider>
				</DesignSystemProvider>

				{/* Meta Pixel — loads after page is interactive so it doesn't block LCP */}
				<Script
					id="meta-pixel"
					strategy="afterInteractive"
					// biome-ignore lint/security/noDangerouslySetInnerHtml: Meta Pixel requires inline script init
					dangerouslySetInnerHTML={{
						__html: `
!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}
(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');
fbq('init','${META_PIXEL_ID}');fbq('track','PageView');
`,
					}}
				/>
			</body>
		</html>
	);
};

export default WebLayout;
