import { DesignSystemProvider } from "@repo/design-system";
import { fonts } from "@repo/design-system/lib/fonts";
import "@repo/design-system/styles/globals.css";
import { Analytics } from "@vercel/analytics/next";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
	title: "GB WhatsApp Ops",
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
				{children}
			</DesignSystemProvider>
			<Analytics />
		</body>
	</html>
);

export default RootLayout;
