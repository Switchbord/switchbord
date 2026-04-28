"use client";

import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "@repo/design-system/components/ui/breadcrumb";
import { usePageBreadcrumbs } from "@/hooks/use-page-breadcrumbs";
import type { BreadcrumbCrumb } from "@/lib/derive-breadcrumbs";

/**
 * Renders the AppShell header breadcrumb. Two modes:
 *
 * - Explicit: caller passes a static `crumbs` array (server components can
 *   use this to avoid a client boundary entirely — see {@link AppShell}).
 * - Auto: caller omits `crumbs`; we derive from the current pathname via
 *   {@link usePageBreadcrumbs}. Intended for layouts that span multiple child
 *   routes where the server can't know the final pathname at render time.
 */
export function AppShellBreadcrumbs({
	crumbs,
}: {
	crumbs?: BreadcrumbCrumb[];
}) {
	const derived = usePageBreadcrumbs();
	const items = crumbs ?? derived;
	return (
		<Breadcrumb>
			<BreadcrumbList>
				{items.map((crumb, i) => {
					const key = crumb.href ? `${crumb.href}` : `${i}-${crumb.label}`;
					const isLast = i === items.length - 1;
					return (
						<span key={key} className="contents">
							{i > 0 && <BreadcrumbSeparator className="hidden md:block" />}
							<BreadcrumbItem className={i > 0 ? "hidden md:block" : undefined}>
								{crumb.href ? (
									<BreadcrumbLink href={crumb.href}>
										{crumb.label}
									</BreadcrumbLink>
								) : isLast ? (
									<BreadcrumbPage>{crumb.label}</BreadcrumbPage>
								) : (
									<span className="font-normal text-muted-foreground">
										{crumb.label}
									</span>
								)}
							</BreadcrumbItem>
						</span>
					);
				})}
			</BreadcrumbList>
		</Breadcrumb>
	);
}
