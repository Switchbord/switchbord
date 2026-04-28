import type { Route } from "next";
import type { BreadcrumbCrumb } from "./derive-breadcrumbs";

export const buildTemplateEditBreadcrumbs = (
	templateName?: string | null,
): BreadcrumbCrumb[] => [
	{ label: "Templates", href: "/templates" as Route },
	{ label: templateName?.trim() || "Draft" },
	{ label: "Edit" },
];
