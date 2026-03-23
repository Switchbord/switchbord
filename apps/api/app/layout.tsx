import type { ReactNode } from "react";

interface RootLayoutProperties {
	readonly children: ReactNode;
}

const RootLayout = ({ children }: RootLayoutProperties) => children;

export default RootLayout;
