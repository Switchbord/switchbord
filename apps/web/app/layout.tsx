import { DesignSystemProvider } from "@repo/design-system";
import { fonts } from "@repo/design-system/lib/fonts";
import "./styles.css";
import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
	title: "Switchbord",
	description:
		"Self-hostable WhatsApp operations platform and Charles replacement.",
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
