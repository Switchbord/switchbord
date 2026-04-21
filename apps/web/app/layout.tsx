import { DesignSystemProvider } from "@repo/design-system";
import { fonts } from "@repo/design-system/lib/fonts";
import "./styles.css";
import type { Metadata } from "next";
import Script from "next/script";
import type { ReactNode } from "react";

export const metadata: Metadata = {
	title: "Switchbord",
	description:
		"Open-source WhatsApp operations platform. Manage broadcasts, templates, and customer conversations. EU-hosted, GDPR-ready.",
	openGraph: {
		title: "Switchbord",
		description:
			"Open-source WhatsApp operations platform. Manage broadcasts, templates, and customer conversations. EU-hosted, GDPR-ready.",
		url: "https://switchbord.ai",
		siteName: "Switchbord",
		images: [
			{
				url: "https://switchbord.ai/og.png",
				width: 1200,
				height: 630,
				alt: "Switchbord — Open-source WhatsApp operations platform",
			},
		],
		type: "website",
	},
	twitter: {
		card: "summary_large_image",
		title: "Switchbord",
		description:
			"Open-source WhatsApp operations platform. Manage broadcasts, templates, and customer conversations. EU-hosted, GDPR-ready.",
		images: ["https://switchbord.ai/og.png"],
	},
};

const META_PIXEL_ID = "1027827489567428";

const WebLayout = ({ children }: { children: ReactNode }) => (
	<html lang="en" suppressHydrationWarning>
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
		</head>
		<body className={fonts}>
			<DesignSystemProvider
				attribute="class"
				defaultTheme="light"
				enableSystem={false}
			>
				{children}
			</DesignSystemProvider>

			{/* Meta Pixel — loads after page is interactive so it doesn't block LCP */}
			{/* biome-ignore lint/security/noDangerouslySetInnerHtml: required for Meta Pixel inline init */}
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

export default WebLayout;
