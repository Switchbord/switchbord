"use client";

import { usePathname } from "next/navigation";
import { MobileBottomBarSafe } from "@/components/mobile-bottom-bar";

/**
 * Renders the mobile bottom tab bar on authenticated pages.
 * Placed in the root layout so it's always available on mobile.
 * The bar auto-hides on screens >= 768px via CSS (md:hidden).
 */
export const MobileBottomBarWrapper = () => {
	const pathname = usePathname();

	// Don't show the bottom bar on auth pages
	if (pathname.startsWith("/sign-in") || pathname.startsWith("/sign-up")) {
		return null;
	}

	return <MobileBottomBarSafe />;
};
