import { auth } from "@repo/auth/server";
import {
	getRuntimeStatus,
	getWorkspaceContext,
	resolveOperatorWorkspaceAccess,
} from "@repo/database";
import { Badge } from "@repo/design-system/components/ui/badge";
import { Button } from "@repo/design-system/components/ui/button";
import { Separator } from "@repo/design-system/components/ui/separator";
import {
	SidebarInset,
	SidebarProvider,
	SidebarTrigger,
} from "@repo/design-system/components/ui/sidebar";
import type { RuntimeStatus, WorkspaceContext } from "@repo/domain";
import { BookOpenTextIcon } from "lucide-react";
import type { Route } from "next";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { OperatorSidebar } from "./operator-sidebar";

const formatEnvironmentLabel = (environment: RuntimeStatus["environment"]) => {
	switch (environment) {
		case "production":
			return "Production";
		case "preview":
			return "Preview";
		default:
			return "Local";
	}
};

const formatWebhookModeLabel = (mode: RuntimeStatus["webhookMode"]) =>
	mode === "supabase" ? "Durable runtime" : "Mock runtime";

const formatBuildLabel = (buildVersion: string) =>
	buildVersion.length > 12 ? buildVersion.slice(0, 12) : buildVersion;

export const AppShell = async ({
	title,
	description,
	actions,
	children,
	runtimeStatus,
	workspaceContext,
}: {
	title: string;
	description: string;
	actions?: ReactNode;
	children: ReactNode;
	runtimeStatus?: RuntimeStatus;
	workspaceContext?: WorkspaceContext;
}) => {
	const authState = await auth();

	if (authState.userId) {
		const access = await resolveOperatorWorkspaceAccess({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		});

		if (access.status !== "active") {
			const reason =
				access.provisioningMode === "invite_only" && !access.role
					? "no-bootstrap"
					: "pending";
			redirect(`/pending-access?reason=${reason}` as Route);
		}
	}

	const [resolvedRuntimeStatus, resolvedWorkspaceContext] = await Promise.all([
		runtimeStatus ?? getRuntimeStatus(),
		workspaceContext ?? getWorkspaceContext(),
	]);
	const environmentLabel = formatEnvironmentLabel(
		resolvedRuntimeStatus.environment,
	);

	return (
		<SidebarProvider defaultOpen>
			<OperatorSidebar
				environmentLabel={environmentLabel}
				workspaceName={resolvedWorkspaceContext.name}
				workspaceSlug={resolvedWorkspaceContext.slug}
			/>
			<SidebarInset className="min-h-screen bg-background text-foreground">
				<header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b bg-background/90 px-4 backdrop-blur">
					<SidebarTrigger />
					<Separator className="h-4" orientation="vertical" />
					<div className="flex min-w-0 flex-1 items-center justify-between gap-3">
						<div className="flex min-w-0 items-center gap-2">
							<div className="min-w-0">
								<p className="truncate text-sm font-medium">
									{resolvedWorkspaceContext.name}
								</p>
								<p className="truncate text-xs text-muted-foreground">
									{resolvedWorkspaceContext.slug} ·{" "}
									{resolvedWorkspaceContext.timezone}
								</p>
							</div>
							<Badge className="hidden md:inline-flex" variant="outline">
								{environmentLabel}
							</Badge>
							<Badge className="hidden lg:inline-flex" variant="secondary">
								{formatWebhookModeLabel(resolvedRuntimeStatus.webhookMode)}
							</Badge>
							<Badge className="hidden xl:inline-flex" variant="outline">
								Build {formatBuildLabel(resolvedRuntimeStatus.buildVersion)}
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
