"use client";

import { cn } from "@repo/design-system/lib/utils";
import {
	BookOpenIcon,
	BotIcon,
	InboxIcon,
	SettingsIcon,
	UsersIcon,
} from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Component, type ReactNode } from "react";
import { useSafeTranslations } from "@/hooks/use-safe-translations";

interface TabItem {
	href: Route;
	labelKey: "inbox" | "contacts" | "campaigns" | "agents" | "settings";
	icon: ReactNode;
	badge?: number;
}

interface MobileBottomBarProps {
	/** Unread conversation count shown as a badge on the Inbox tab. */
	inboxUnreadCount?: number;
}

const tabs: Omit<TabItem, "badge">[] = [
	{
		href: "/inbox" as Route,
		labelKey: "inbox",
		icon: <InboxIcon className="size-5" />,
	},
	{
		href: "/contacts" as Route,
		labelKey: "contacts",
		icon: <UsersIcon className="size-5" />,
	},
	{
		href: "/campaigns" as Route,
		labelKey: "campaigns",
		icon: <BookOpenIcon className="size-5" />,
	},
	{
		href: "/agents" as Route,
		labelKey: "agents",
		icon: <BotIcon className="size-5" />,
	},
	{
		href: "/settings" as Route,
		labelKey: "settings",
		icon: <SettingsIcon className="size-5" />,
	},
];

export const MobileBottomBar = ({
	inboxUnreadCount = 0,
}: MobileBottomBarProps) => {
	const pathname = usePathname();
	// BORD-462: degrade gracefully if rendered outside NextIntlClientProvider.
	const { t } = useSafeTranslations("sidebar");

	return (
		<nav
			className="fixed inset-x-0 bottom-0 z-50 flex md:hidden h-14 items-center justify-around border-t border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80"
			aria-label={t("mobileNavigation")}
		>
			{tabs.map((tab) => {
				const isActive =
					tab.href === "/inbox"
						? pathname === "/" || pathname.startsWith("/inbox")
						: pathname.startsWith(tab.href);

				return (
					<Link
						key={tab.href}
						href={tab.href}
						role="tab"
						aria-selected={isActive}
						className={cn(
							"relative flex flex-col items-center gap-0.5 px-2 py-1 text-[10px] font-medium transition-colors",
							isActive
								? "text-emerald-600 dark:text-emerald-400"
								: "text-muted-foreground hover:text-foreground",
						)}
					>
						<div className="relative">
							{tab.icon}
							{tab.href === "/inbox" && inboxUnreadCount > 0 ? (
								<span className="absolute -right-2 -top-1 flex size-4 items-center justify-center rounded-full bg-emerald-600 text-[9px] font-bold leading-none text-white dark:bg-emerald-500">
									{inboxUnreadCount > 99 ? "99+" : inboxUnreadCount}
								</span>
							) : null}
						</div>
						<span>{t(tab.labelKey)}</span>
					</Link>
				);
			})}
		</nav>
	);
};

// ---------------------------------------------------------------------------
// Error boundary - guards against the MissingNextIntlClientProviderError that
// occurred during release 46121570fa5eb40a (BORD-630).  If next-intl context
// is absent the bar is silently omitted rather than crashing the whole page.
// ---------------------------------------------------------------------------

interface IntlBoundaryState {
	hasError: boolean;
}

class MobileBottomBarIntlBoundary extends Component<
	{ children: ReactNode },
	IntlBoundaryState
> {
	constructor(props: { children: ReactNode }) {
		super(props);
		this.state = { hasError: false };
	}

	static getDerivedStateFromError(error: Error): IntlBoundaryState {
		// Only catch the specific next-intl provider-missing error.
		// All other errors should propagate to parent boundaries — return
		// hasError: false so render() falls through to re-throw behaviour.
		const isIntlError = error.message?.includes("NextIntlClientProvider");
		return { hasError: isIntlError };
	}

	override componentDidCatch(error: Error) {
		// Re-throw non-intl errors so they propagate to parent error boundaries.
		// getDerivedStateFromError already set hasError: false for these, but
		// componentDidCatch is needed to actually surface them upstream.
		if (!error.message?.includes("NextIntlClientProvider")) {
			throw error;
		}
	}

	override render() {
		if (this.state.hasError) {
			// Render a bare icon-only nav so mobile users can still navigate.
			return (
				<nav
					className="fixed inset-x-0 bottom-0 z-50 flex md:hidden h-14 items-center justify-around border-t border-border bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/80"
					aria-label="Navigation"
				>
					{tabs.map((tab) => (
						<Link
							key={tab.href}
							href={tab.href}
							role="tab"
							className="relative flex flex-col items-center gap-0.5 px-2 py-1 text-[10px] font-medium text-muted-foreground transition-colors hover:text-foreground"
						>
							<div className="relative">{tab.icon}</div>
						</Link>
					))}
				</nav>
			);
		}
		return this.props.children;
	}
}

/**
 * MobileBottomBar wrapped in an error boundary that silently catches
 * MissingNextIntlClientProviderError (BORD-630).
 */
export const MobileBottomBarSafe = (props: MobileBottomBarProps) => (
	<MobileBottomBarIntlBoundary>
		<MobileBottomBar {...props} />
	</MobileBottomBarIntlBoundary>
);
