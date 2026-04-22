import type { Route } from "next";

export type BreadcrumbCrumb = {
	label: string;
	href?: Route;
};

/**
 * Maps pathname segments to human-readable labels.
 * Dynamic segments like a UUID can be overridden per-page via the `overrides`
 * argument to {@link deriveBreadcrumbs}.
 */
export const BREADCRUMB_SEGMENT_LABELS: Record<string, string> = {
	inbox: "Inbox",
	contacts: "Contacts",
	agents: "Agents",
	journeys: "Journeys",
	flows: "Flows",
	campaigns: "Campaigns",
	performance: "Performance",
	compare: "Compare",
	templates: "Templates",
	new: "New",
	studio: "Studio",
	edit: "Edit",
	settings: "Settings",
	general: "General",
	access: "Access",
	billing: "Billing",
	integrations: "Integrations",
	channels: "Channels",
	channel: "Channel",
	ai: "AI Providers",
	"ai-providers": "AI Providers",
	"api-keys": "API keys",
	developers: "Developers",
	"customer-data": "Customer data",
	"getting-started": "Getting started",
	operations: "Operations",
	usage: "Usage",
	insights: "Insights",
	"agent-runs": "Agent runs",
	config: "Config",
	tools: "Tools",
	mcp: "MCP",
	runs: "Runs",
	setup: "Setup",
	welcome: "Welcome",
	dashboard: "Dashboard",
	workspaces: "Workspaces",
	messaging: "Messaging",
	utilities: "Utilities",
};

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function prettifyBreadcrumbSegment(slug: string): string {
	// UUIDs and uuid-like: truncate to first 8 chars with …
	if (UUID_PATTERN.test(slug)) {
		return `${slug.slice(0, 8)}…`;
	}
	// kebab-case → Title Case
	return slug
		.split("-")
		.map((w) => (w.length > 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w))
		.join(" ");
}

/**
 * Pure, framework-agnostic breadcrumb derivation helper.
 *
 * Given a pathname such as `/settings/integrations/channels`, returns
 * `[{ label: "Settings", href: "/settings" }, { label: "Integrations", href: "/settings/integrations" }, { label: "Channels" }]`.
 *
 * Pass `overrides` keyed by segment index to replace any crumb, e.g. for
 * dynamic `[id]` segments where you want to display an entity name.
 */
export function deriveBreadcrumbs(
	pathname: string,
	overrides?: Record<number, BreadcrumbCrumb>,
): BreadcrumbCrumb[] {
	const segments = pathname.split("/").filter(Boolean);
	const crumbs: BreadcrumbCrumb[] = [];
	let acc = "";
	segments.forEach((seg, i) => {
		acc += `/${seg}`;
		const isLast = i === segments.length - 1;
		const override = overrides?.[i];
		if (override) {
			// Honor explicit override but apply the same "last crumb has no href"
			// rule unless the override itself set one.
			crumbs.push({
				label: override.label,
				href: isLast ? override.href : (override.href ?? (acc as Route)),
			});
			return;
		}
		const label =
			BREADCRUMB_SEGMENT_LABELS[seg] ?? prettifyBreadcrumbSegment(seg);
		crumbs.push({ label, href: isLast ? undefined : (acc as Route) });
	});
	return crumbs;
}
