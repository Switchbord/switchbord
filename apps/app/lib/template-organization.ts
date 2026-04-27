import type { Template } from "@repo/domain";

export const TEMPLATE_CATEGORY_ORDER = [
	"utility",
	"marketing",
	"authentication",
] as const;

export const TEMPLATE_LOCALE_ORDER = ["it", "it_IT", "en_US", "en"] as const;

export const TEMPLATE_CATEGORY_LABELS: Record<Template["category"], string> = {
	utility: "Utility",
	marketing: "Marketing",
	authentication: "Authentication",
};

export const TEMPLATE_LOCALE_LABELS: Record<string, string> = {
	it: "Italian",
	it_IT: "Italian",
	en: "English",
	en_US: "English",
};

export const DEFAULT_VISIBLE_TEMPLATE_LOCALES = new Set(["it", "it_IT"]);

export const getTemplateDisplayName = (template: Template): string =>
	template.prettyName?.trim() || humanizeTemplateName(template.name);

export const humanizeTemplateName = (name: string): string =>
	name
		.split("_")
		.filter(Boolean)
		.map((part) => part.charAt(0).toUpperCase() + part.slice(1))
		.join(" ");

export const localeRank = (locale: string): number => {
	const index = TEMPLATE_LOCALE_ORDER.indexOf(
		locale as (typeof TEMPLATE_LOCALE_ORDER)[number],
	);
	return index === -1 ? TEMPLATE_LOCALE_ORDER.length : index;
};

export const categoryRank = (category: Template["category"]): number => {
	const index = TEMPLATE_CATEGORY_ORDER.indexOf(category);
	return index === -1 ? TEMPLATE_CATEGORY_ORDER.length : index;
};

export const templateSort = (a: Template, b: Template): number => {
	const aOrder = a.workspaceDisplayOrder ?? Number.MAX_SAFE_INTEGER;
	const bOrder = b.workspaceDisplayOrder ?? Number.MAX_SAFE_INTEGER;
	if (aOrder !== bOrder) return aOrder - bOrder;

	const byLocale = localeRank(a.locale) - localeRank(b.locale);
	if (byLocale !== 0) return byLocale;

	const byCategory = categoryRank(a.category) - categoryRank(b.category);
	if (byCategory !== 0) return byCategory;

	return getTemplateDisplayName(a).localeCompare(getTemplateDisplayName(b));
};

export const isTemplateVisibleInInbox = (template: Template): boolean => {
	if (template.workspaceHidden) return false;
	return DEFAULT_VISIBLE_TEMPLATE_LOCALES.has(template.locale);
};

export const groupTemplatesByCategory = (
	templates: readonly Template[],
): Array<{ category: Template["category"]; templates: Template[] }> =>
	TEMPLATE_CATEGORY_ORDER.map((category) => ({
		category,
		templates: templates
			.filter((template) => template.category === category)
			.sort(templateSort),
	})).filter((group) => group.templates.length > 0);
