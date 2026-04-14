/**
 * usePageContext — determines the current page entity for Margaret context injection.
 */
"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useMemo } from "react";

export interface PageContext {
	pageType:
		| "inbox"
		| "conversation"
		| "contact"
		| "settings"
		| "setup"
		| "dashboard";
	entityId?: string;
	entityData?: Record<string, unknown>;
	breadcrumb?: string;
}

export function usePageContext(): PageContext {
	const pathname = usePathname();
	const searchParams = useSearchParams();

	return useMemo(() => {
		if (pathname === "/inbox") {
			return {
				pageType: "inbox",
				breadcrumb: "Inbox",
			};
		}

		if (pathname.startsWith("/contacts")) {
			const segments = pathname.split("/");
			const contactId = segments[2];
			if (contactId) {
				return {
					pageType: "contact",
					entityId: contactId,
					breadcrumb: `Contact — ${contactId}`,
				};
			}
			return {
				pageType: "contact",
				breadcrumb: "Contacts",
			};
		}

		if (pathname === "/setup") {
			return {
				pageType: "setup",
				breadcrumb: "Settings / Setup",
			};
		}

		if (pathname === "/settings") {
			const tab = searchParams.get("tab") ?? "general";
			const label = tab
				.replace(/-/g, " ")
				.replace(/\b\w/g, (c) => c.toUpperCase());
			return {
				pageType: "settings",
				breadcrumb: `Settings / ${label}`,
			};
		}

		return {
			pageType: "dashboard",
			breadcrumb: pathname === "/" ? "Home" : pathname.slice(1),
		};
	}, [pathname, searchParams]);
}
