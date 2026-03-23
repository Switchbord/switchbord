import { DesignSystemProvider } from "@repo/design-system";
import "@repo/design-system/styles/globals.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
	title: "GB WhatsApp Ops",
	description:
		"Self-hostable WhatsApp operations platform and Charles replacement.",
};

const WebLayout = ({ children }: { children: ReactNode }) => (
	<html lang="en" suppressHydrationWarning>
		<body>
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
