import { DesignSystemProvider } from "@repo/design-system";
import { fonts } from "@repo/design-system/lib/fonts";
import "./styles.css";
import type { Metadata } from "next";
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

const WebLayout = ({ children }: { children: ReactNode }) => (
	<html lang="en" suppressHydrationWarning>
		<body className={fonts}>
			<DesignSystemProvider
				attribute="class"
				defaultTheme="light"
				enableSystem={false}
			>
				{children}
			</DesignSystemProvider>
		</body>
	</html>
);

export default WebLayout;
