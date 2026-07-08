"use client";

import { cn } from "@repo/design-system/lib/utils";
import type { WorkspaceMemberRole } from "@repo/domain";
import {
	AudioLinesIcon,
	BookOpenIcon,
	BotIcon,
	CreditCardIcon,
	DatabaseIcon,
	GlobeIcon,
	InboxIcon,
	LineChartIcon,
	MessageSquareIcon,
	PhoneCallIcon,
	PlugZapIcon,
	SettingsIcon,
	UsersIcon,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { isContactCenterRole } from "@/lib/workspace-role-access";
import { useSettingsOverview } from "./settings-context";

// ── Navigation structure ─────────────────────────────────────────────────

type SettingsNavItem = {
	readonly labelKey: string;
	readonly href: Route;
	readonly icon: ReactNode;
	readonly requiredRole?: ReadonlySet<WorkspaceMemberRole>;
	readonly contactCenterHidden?: boolean;
};

type SettingsNavGroup = {
	readonly labelKey?: string;
	readonly items: readonly SettingsNavItem[];
};

const canAccess = (
	role: WorkspaceMemberRole | null,
	item: SettingsNavItem,
): boolean => {
	if (item.contactCenterHidden && isContactCenterRole(role)) return false;
	if (!item.requiredRole) return true;
	if (!role) return false;
	return item.requiredRole.has(role);
};

const ACCESS_MANAGEMENT_ROLES: ReadonlySet<WorkspaceMemberRole> = new Set([
	"owner",
	"admin",
]);

const DEVELOPER_CONFIG_ROLES: ReadonlySet<WorkspaceMemberRole> = new Set([
	"owner",
	"admin",
]);

const BILLING_ROLES: ReadonlySet<WorkspaceMemberRole> = new Set([
	"owner",
	"billing",
]);

const NAV_GROUPS: readonly SettingsNavGroup[] = [
	{
		labelKey: "groups.workspace",
		items: [
			{
				labelKey: "items.general",
				href: "/settings/general" as Route,
				icon: <SettingsIcon className="size-4" />,
				contactCenterHidden: true,
			},
			{
				labelKey: "items.userManagement",
				href: "/settings/access" as Route,
				icon: <UsersIcon className="size-4" />,
				requiredRole: ACCESS_MANAGEMENT_ROLES,
			},
		],
	},
	{
		labelKey: "groups.channels",
		items: [
			{
				labelKey: "items.whatsapp",
				href: "/settings/integrations/channels/whatsapp" as Route,
				icon: <MessageSquareIcon className="size-4" />,
				contactCenterHidden: true,
			},
			{
				labelKey: "items.websiteWidget",
				href: "/settings/integrations/channels/website-widget" as Route,
				icon: <GlobeIcon className="size-4" />,
				contactCenterHidden: true,
			},
		],
	},
	{
		labelKey: "groups.operations",
		items: [
			{
				labelKey: "items.inbox",
				href: "/settings/inbox" as Route,
				icon: <InboxIcon className="size-4" />,
			},
			{
				labelKey: "items.messaging",
				href: "/settings/messaging" as Route,
				icon: <GlobeIcon className="size-4" />,
				contactCenterHidden: true,
			},
			{
				labelKey: "items.usage",
				href: "/settings/usage" as Route,
				icon: <LineChartIcon className="size-4" />,
				contactCenterHidden: true,
			},
		],
	},
	{
		labelKey: "groups.platform",
		items: [
			{
				labelKey: "items.aiProviders",
				href: "/settings/integrations/ai/providers" as Route,
				icon: <BotIcon className="size-4" />,
				contactCenterHidden: true,
			},
			{
				labelKey: "items.voiceElevenLabs",
				href: "/settings/integrations/ai/elevenlabs" as Route,
				icon: <AudioLinesIcon className="size-4" />,
				contactCenterHidden: true,
			},
			{
				labelKey: "items.data",
				href: "/settings/customer-data" as Route,
				icon: <DatabaseIcon className="size-4" />,
				contactCenterHidden: true,
			},
			{
				labelKey: "items.gbAgent",
				href: "/settings/integrations/gb-agent" as Route,
				icon: <BotIcon className="size-4" />,
				requiredRole: DEVELOPER_CONFIG_ROLES,
				contactCenterHidden: true,
			},
			{
				labelKey: "items.wildix",
				href: "/settings/integrations/wildix" as Route,
				icon: <PhoneCallIcon className="size-4" />,
				requiredRole: DEVELOPER_CONFIG_ROLES,
				contactCenterHidden: true,
			},
			{
				labelKey: "items.webhooksApi",
				href: "/settings/integrations/webhooks" as Route,
				icon: <PlugZapIcon className="size-4" />,
				contactCenterHidden: true,
			},
			{
				labelKey: "items.developers",
				href: "/settings/integrations/developers" as Route,
				icon: <PlugZapIcon className="size-4" />,
				contactCenterHidden: true,
			},
		],
	},
	{
		labelKey: "groups.organization",
		items: [
			{
				labelKey: "items.billing",
				href: "/settings/billing" as Route,
				icon: <CreditCardIcon className="size-4" />,
				requiredRole: BILLING_ROLES,
			},
			{
				labelKey: "items.workspaces",
				href: "/settings/workspaces" as Route,
				icon: <BookOpenIcon className="size-4" />,
				contactCenterHidden: true,
			},
		],
	},
];

// ── Active section detection ─────────────────────────────────────────────

const isActivePath = (href: string, pathname: string): boolean => {
	// Exact match
	if (pathname === href) return true;
	// Prefix match for nested routes (e.g. /settings/integrations/channels/whatsapp
	// should highlight "WhatsApp" even for deeper paths)
	if (pathname.startsWith(`${href}/`)) return true;
	// Special: /settings/integrations/ai/{providers|openai|anthropic|openrouter|groq}
	// highlight the single "AI providers" nav item. ElevenLabs has its own nav
	// entry because it configures voice agents rather than text/STT providers.
	if (
		href === "/settings/integrations/ai/providers" &&
		pathname.startsWith("/settings/integrations/ai") &&
		!pathname.startsWith("/settings/integrations/ai/elevenlabs")
	)
		return true;
	// Special: /settings/channel redirects to whatsapp
	if (
		href === "/settings/integrations/channels/whatsapp" &&
		pathname === "/settings/channel"
	)
		return true;
	return false;
};

export const getVisibleSettingsNavItemsForRole = (
	role: WorkspaceMemberRole | null,
) =>
	NAV_GROUPS.flatMap((group) =>
		group.items.filter((item) => canAccess(role, item)),
	);

// ── Mobile navigation ────────────────────────────────────────────────────

const MobileNav = ({
	groups,
	currentRole,
	pathname,
}: {
	groups: readonly SettingsNavGroup[];
	currentRole: WorkspaceMemberRole | null;
	pathname: string;
}) => {
	const t = useTranslations("settings.nav");
	const allItems = groups.flatMap((group) =>
		group.items.filter((item) => canAccess(currentRole, item)),
	);

	return (
		<div className="md:hidden">
			<div className="flex gap-1 overflow-x-auto pb-2 scrollbar-none">
				{allItems.map((item) => {
					const active = isActivePath(item.href, pathname);
					return (
						<Link
							key={item.href}
							href={item.href}
							className={cn(
								"inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
								active
									? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
									: "text-muted-foreground hover:bg-accent hover:text-foreground",
							)}
						>
							{item.icon}
							{t(item.labelKey)}
						</Link>
					);
				})}
			</div>
		</div>
	);
};

// ── Desktop sidebar ──────────────────────────────────────────────────────

const SidebarNav = ({
	groups,
	currentRole,
	pathname,
}: {
	groups: readonly SettingsNavGroup[];
	currentRole: WorkspaceMemberRole | null;
	pathname: string;
}) => {
	const t = useTranslations("settings.nav");

	return (
		<nav className="hidden md:flex md:w-52 md:flex-col md:shrink-0">
			<div className="flex flex-col gap-6">
				{groups.map((group, groupIndex) => {
					const visibleItems = group.items.filter((item) =>
						canAccess(currentRole, item),
					);
					if (visibleItems.length === 0) return null;

					return (
						<div key={group.labelKey ?? groupIndex}>
							{group.labelKey && (
								<p className="mb-2 px-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground/60">
									{t(group.labelKey)}
								</p>
							)}
							<div className="flex flex-col gap-0.5">
								{visibleItems.map((item) => {
									const active = isActivePath(item.href, pathname);
									return (
										<Link
											key={item.href}
											href={item.href}
											className={cn(
												"flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors",
												active
													? "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
													: "text-muted-foreground hover:bg-accent hover:text-foreground",
											)}
										>
											{item.icon}
											{t(item.labelKey)}
										</Link>
									);
								})}
							</div>
							{groupIndex < groups.length - 1 && (
								<div className="mt-4 border-t border-border/40" />
							)}
						</div>
					);
				})}
			</div>
		</nav>
	);
};

// ── Main layout component ────────────────────────────────────────────────

export const SettingsLayout = ({ children }: { children: ReactNode }) => {
	const pathname = usePathname();
	const { currentRole } = useSettingsOverview();

	return (
		<div className="flex flex-col gap-4">
			{/* Mobile: horizontal scrollable nav */}
			<MobileNav
				groups={NAV_GROUPS}
				currentRole={currentRole}
				pathname={pathname}
			/>

			{/* Two-column layout: sidebar + content */}
			<div className="flex gap-8">
				<SidebarNav
					groups={NAV_GROUPS}
					currentRole={currentRole}
					pathname={pathname}
				/>
				<main className="min-w-0 flex-1">{children}</main>
			</div>
		</div>
	);
};
