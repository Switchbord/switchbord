import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import { Separator } from "@repo/design-system/components/ui/separator";
import {
	SidebarInset,
	SidebarProvider,
	SidebarTrigger,
} from "@repo/design-system/components/ui/sidebar";
import { BookOpenTextIcon } from "lucide-react";
import type { ReactNode } from "react";
import { OperatorSidebar } from "./operator-sidebar";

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
}) => {
	const environmentLabel =
		process.env.VERCEL_ENV === "production"
			? "Production"
			: process.env.VERCEL_ENV === "preview"
				? "Preview"
				: "Local";

	return (
		<SidebarProvider defaultOpen>
			<OperatorSidebar />
			<SidebarInset className="min-h-screen bg-background text-foreground">
				<header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b bg-background/90 px-4 backdrop-blur">
					<SidebarTrigger />
					<Separator className="h-4" orientation="vertical" />
					<div className="flex min-w-0 flex-1 items-center justify-between gap-3">
						<div className="flex min-w-0 items-center gap-2">
							<p className="truncate text-sm font-medium">
								GB WhatsApp Platform
							</p>
							<Badge className="hidden sm:inline-flex" variant="outline">
								{environmentLabel}
							</Badge>
						</div>
						<Button asChild size="sm" variant="ghost">
							<a href="http://localhost:3004" rel="noreferrer" target="_blank">
								<BookOpenTextIcon data-icon="inline-start" />
								Docs
							</a>
						</Button>
					</div>
				</header>
				<div className="mx-auto flex w-full max-w-[1600px] flex-col gap-6 px-6 py-6">
					<div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
						<div className="space-y-1">
							<h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
							<p className="text-sm text-muted-foreground">{description}</p>
						</div>
						{actions ? (
							<div className="flex flex-wrap items-center gap-2">{actions}</div>
						) : null}
					</div>
					{children}
				</div>
			</SidebarInset>
		</SidebarProvider>
	);
};
