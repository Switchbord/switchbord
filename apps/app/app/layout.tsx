import { PostHogProvider } from "@/lib/posthog-provider";
import { MobileBottomBarWrapper } from "@/components/mobile-bottom-bar-wrapper";
import { DesignSystemProvider } from "@repo/design-system";
import { fonts } from "@repo/design-system/lib/fonts";
import "@repo/design-system/styles/globals.css";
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

const RootLayout = ({ children }: { children: ReactNode }) => (
	<html lang="en" suppressHydrationWarning>
		<body className={fonts}>
			<DesignSystemProvider
				attribute="class"
				defaultTheme="light"
				enableSystem={false}
			>
			<PostHogProvider>{children}</PostHogProvider>
				<MobileBottomBarWrapper />
			</DesignSystemProvider>
		</body>
	</html>
);

export default RootLayout;
