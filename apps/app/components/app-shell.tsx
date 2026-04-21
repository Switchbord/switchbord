import { auth } from "@repo/auth/server";
import {
	createAdminClient,
	getRuntimeStatus,
	getUserWorkspaces,
} from "@repo/database";
import {
	Breadcrumb,
	BreadcrumbItem,
	BreadcrumbLink,
	BreadcrumbList,
	BreadcrumbPage,
	BreadcrumbSeparator,
} from "@repo/design-system/components/ui/breadcrumb";
import { Separator } from "@repo/design-system/components/ui/separator";
import {
	SidebarInset,
	SidebarProvider,
	SidebarTrigger,
} from "@repo/design-system/components/ui/sidebar";
import type { RuntimeStatus, WorkspaceContext } from "@repo/domain";
import type { Route } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { defaultLocale, LOCALE_COOKIE, type Locale } from "@/i18n/routing";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";
import type { WorkspaceInfo } from "@/lib/workspace-context";
import { version as appVersion } from "../../../package.json";
import { CommandPalette } from "./command-palette";
import { CommandPaletteProvider } from "./command-palette-provider";
import { MargaretProvider } from "./margaret-provider";
import { OnboardingRecoveryAlert } from "./onboarding-recovery-alert";
import { WorkspaceNameBadge } from "./workspace-name-badge";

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

const formatBuildLabel = (buildVersion: string) =>
	buildVersion.length > 12 ? buildVersion.slice(0, 12) : buildVersion;

/**
 * Multi-level breadcrumb: [{ label: "Settings", href?: "/settings" }, { label: "Provider" }]
 * For single-level (most pages), just pass [{ label: "Inbox" }] which renders the same as before.
 */
type BreadcrumbCrumb = {
	label: string;
	href?: Route;
};

export const AppShell = async ({
	title,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: kept for API compatibility
	description,
	breadcrumbs,
	actions,
	children,
	runtimeStatus,
	workspaceContext,
	noPadding = false,
}: {
	title: string;
	description: string;
	breadcrumbs?: BreadcrumbCrumb[];
	actions?: ReactNode;
	children: ReactNode;
	runtimeStatus?: RuntimeStatus;
	workspaceContext?: WorkspaceContext;
	noPadding?: boolean;
}) => {
	const authState = await auth();

	let currentWorkspaceId: string | null = workspaceContext?.id ?? null;
	let currentWorkspaceRole = "user";
	let resolvedWorkspaceContext = workspaceContext ?? null;
	let memberships: Array<{
		workspace: { id: string; slug: string; name: string };
		role: string;
	}> = [];
	let currentWorkspaceInfo: WorkspaceInfo | null = null;
	let workspaceInfoList: WorkspaceInfo[] = [];

	if (authState.userId) {
		const access = await resolveOperatorWorkspaceAccessForRequest({
			userId: authState.userId,
			email: authState.user?.email,
			emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		});

		if (access.status === "no_workspace") {
			redirect("/create-workspace" as Route);
		}

		if (access.status !== "active" || !access.workspace) {
			redirect("/pending-access?reason=pending" as Route);
		}

		currentWorkspaceId = access.workspace.id;
		currentWorkspaceRole = access.role ?? "user";
		resolvedWorkspaceContext = access.workspace;
		memberships = (await getUserWorkspaces(authState.userId)).map(
			(membership) => ({
				workspace: {
					id: membership.workspace.id,
					slug: membership.workspace.slug,
					name: membership.workspace.name,
				},
				role: membership.role,
			}),
		);

		// Build WorkspaceInfo objects for the switcher
		currentWorkspaceInfo = {
			id: access.workspace.id,
			slug: access.workspace.slug,
			name: access.workspace.name,
			role: currentWorkspaceRole,
			logoUrl: null,
		};

		workspaceInfoList = memberships.map((m) => ({
			id: m.workspace.id,
			slug: m.workspace.slug,
			name: m.workspace.name,
			role: m.role,
			logoUrl: null,
		}));
	}

	if (!resolvedWorkspaceContext) {
		redirect("/sign-in" as Route);
	}

	const resolvedRuntimeStatus =
		// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
		runtimeStatus ?? (await getRuntimeStatus(currentWorkspaceId!));
	const environmentLabel = formatEnvironmentLabel(
		resolvedRuntimeStatus.environment,
	);

	// Resolve the current locale from cookie
	const cookieStore = await cookies();
	const localeCookie = cookieStore.get(LOCALE_COOKIE)?.value;
	const locale: Locale =
		localeCookie && ["en", "it"].includes(localeCookie)
			? (localeCookie as Locale)
			: defaultLocale;

	// Determine onboarding completion so the sidebar can surface a
	// "Getting started" shortcut only while the operator has not yet
	// finished the welcome wizard.
	let onboardingComplete = true;
	if (authState.userId && currentWorkspaceId) {
		try {
			const admin = createAdminClient();
			const result = await (
				admin as unknown as {
					from: (t: string) => {
						select: (cols: string) => {
							eq: (
								c: string,
								v: string,
							) => {
								eq: (
									c: string,
									v: string,
								) => {
									eq: (
										c: string,
										v: string,
									) => Promise<{ data: { step_name: string }[] | null }>;
								};
							};
						};
					};
				}
			)
				.from("onboarding_events")
				.select("step_name")
				.eq("workspace_id", currentWorkspaceId)
				.eq("user_id", authState.userId)
				.eq("step_name", "welcome_completed");
			onboardingComplete = (result.data ?? []).length > 0;
		} catch {
			// If the query fails (e.g. migration not applied in a given env),
			// default to "complete" so we don't nag operators.
			onboardingComplete = true;
		}
	}

	// Build breadcrumb items — either from explicit prop or fallback to title
	const crumbItems: BreadcrumbCrumb[] = breadcrumbs ?? [{ label: title }];

	return (
		<SidebarProvider defaultOpen>
			<CommandPaletteProvider>
				<MargaretProvider
					environmentLabel={environmentLabel}
					// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
					currentWorkspace={currentWorkspaceInfo!}
					workspaces={workspaceInfoList}
					onboardingComplete={onboardingComplete}
					locale={locale}
				>
					<SidebarInset>
						<header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b bg-background/90 px-4 backdrop-blur">
							<SidebarTrigger />
							<Separator className="h-4" orientation="vertical" />
							<WorkspaceNameBadge
								name={
									currentWorkspaceInfo?.name ?? resolvedWorkspaceContext.name
								}
							/>
							<div className="flex min-w-0 flex-1 items-center gap-2">
								<Breadcrumb>
									<BreadcrumbList>
										{crumbItems.map((crumb, i) => (
											<span key={crumb.label} className="contents">
												{i > 0 && (
													<BreadcrumbSeparator className="hidden md:block" />
												)}
												<BreadcrumbItem
													className={i > 0 ? "hidden md:block" : undefined}
												>
													{crumb.href ? (
														<BreadcrumbLink href={crumb.href}>
															{crumb.label}
														</BreadcrumbLink>
													) : (
														<BreadcrumbPage>{crumb.label}</BreadcrumbPage>
													)}
												</BreadcrumbItem>
											</span>
										))}
									</BreadcrumbList>
								</Breadcrumb>
							</div>
							<div className="ml-auto flex items-center gap-3 text-xs text-muted-foreground">
								<span className="hidden md:inline font-mono">
									v{appVersion} &middot;{" "}
									{formatBuildLabel(resolvedRuntimeStatus.buildVersion)}
								</span>
								<span className="hidden lg:inline">
									&copy; {new Date().getFullYear()} Switchbord.ai
								</span>
							</div>
							{actions ? (
								<div className="flex items-center gap-2">{actions}</div>
							) : null}
						</header>
						{noPadding ? (
							<div className="flex flex-col flex-1 min-h-0 overflow-hidden">
								{children}
							</div>
						) : (
							<>
								<OnboardingRecoveryAlert />
								<div className="mx-auto flex w-full max-w-[1600px] flex-col gap-6 px-4 md:px-6 py-6">
									{children}
								</div>
							</>
						)}
					</SidebarInset>
					<CommandPalette />
				</MargaretProvider>
			</CommandPaletteProvider>
		</SidebarProvider>
	);
};
