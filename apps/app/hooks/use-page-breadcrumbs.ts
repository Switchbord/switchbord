"use client";

import { usePathname } from "next/navigation";
import {
	type BreadcrumbCrumb,
	deriveBreadcrumbs,
} from "@/lib/derive-breadcrumbs";

/**
 * Client-side convenience hook that derives breadcrumbs from the current
 * pathname. Thin wrapper around {@link deriveBreadcrumbs}.
 *
 * Pages that render their own `AppShell` and know their pathname statically
 * (e.g. `/settings/billing`) should prefer calling `deriveBreadcrumbs` on the
 * server side with the known path. This hook is for components that genuinely
 * need the runtime pathname — typically wrappers inside a layout that spans
 * multiple child routes.
 */
export function usePageBreadcrumbs(
	overrides?: Record<number, BreadcrumbCrumb>,
): BreadcrumbCrumb[] {
	const pathname = usePathname();
	return deriveBreadcrumbs(pathname, overrides);
}
