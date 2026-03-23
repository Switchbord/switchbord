import { OrganizationSwitcher, UserButton } from "@repo/auth/client";
import { Button } from "@repo/design-system/components/ui/button";
import { Separator } from "@repo/design-system/components/ui/separator";
import type { ReactNode } from "react";

const navigation = [
	{ href: "/inbox", label: "Inbox" },
	{ href: "/contacts", label: "Contacts" },
	{ href: "/templates", label: "Templates" },
	{ href: "/campaigns", label: "Campaigns" },
	{ href: "/journeys", label: "Journeys" },
	{ href: "/operations", label: "Operations" },
	{ href: "/runtime", label: "Runtime" },
	{ href: "/settings", label: "Settings" },
] as const;

export const AppShell = ({
	title,
	description,
	actions,
	children,
}: {
	title: string;
	description: string;
	actions?: ReactNode;
	children: ReactNode;
}) => (
	<div className="min-h-screen bg-background text-foreground">
		<div className="border-b bg-card/80 backdrop-blur">
			<div className="mx-auto flex max-w-[1600px] items-center justify-between gap-4 px-6 py-4">
				<div className="flex min-w-0 items-center gap-4">
					<OrganizationSwitcher />
					<Separator className="hidden h-8 md:block" orientation="vertical" />
					<div className="hidden items-center gap-2 md:flex">
						{navigation.map((item) => (
							<Button asChild key={item.href} size="sm" variant="ghost">
								<a href={item.href}>{item.label}</a>
							</Button>
						))}
					</div>
				</div>
				<div className="flex items-center gap-2">
					{actions}
					<UserButton />
				</div>
			</div>
		</div>
		<div className="mx-auto flex max-w-[1600px] flex-col gap-6 px-6 py-6">
			<div className="space-y-1">
				<h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
				<p className="text-sm text-muted-foreground">{description}</p>
			</div>
			{children}
		</div>
	</div>
);
