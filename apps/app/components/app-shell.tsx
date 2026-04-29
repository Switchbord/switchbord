import { auth } from "@repo/auth/server";
import {
	getRuntimeStatus,
	getSettingsOverview,
	getUserSettingsProfile,
	getUserWorkspaces,
} from "@repo/database";
import { Separator } from "@repo/design-system/components/ui/separator";
import {
	SidebarInset,
	SidebarProvider,
	SidebarTrigger,
} from "@repo/design-system/components/ui/sidebar";
import type {
	RuntimeStatus,
	WorkspaceContext,
	WorkspaceMemberRole,
} from "@repo/domain";
import type { Route } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import {
	defaultLocale,
	LOCALE_COOKIE,
	type Locale,
	locales,
} from "@/i18n/routing";
import type { BreadcrumbCrumb } from "@/lib/derive-breadcrumbs";
import { shouldShowGettingStartedFlow } from "@/lib/onboarding-access";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";
import type { WorkspaceInfo } from "@/lib/workspace-context";
import { version as appVersion } from "../../../package.json";
import { AppShellBreadcrumbs } from "./app-shell-breadcrumbs";
import { CommandPalette } from "./command-palette";
import { CommandPaletteProvider } from "./command-palette-provider";
import { MargaretProvider } from "./margaret-provider";
import { OnboardingRecoveryAlert } from "./onboarding-recovery-alert";
import { UserIdentify } from "./user-identify";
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
 *
 * Pass `"auto"` to derive the breadcrumb from the current pathname client-side
 * via {@link AppShellBreadcrumbs}. Useful for layouts that span multiple child
 * routes (e.g. settings) where the server cannot know the final pathname.
 */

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
	breadcrumbs?: BreadcrumbCrumb[] | "auto";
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
	let currentUserDisplayName = authState.user?.email ?? "Operator";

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
		try {
			const profile = await getUserSettingsProfile({
				workspaceId: access.workspace.id,
				userId: authState.userId,
				email: authState.user?.email ?? null,
			});
			currentUserDisplayName = profile.displayName;
		} catch {
			currentUserDisplayName = authState.user?.email ?? "Operator";
		}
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
		localeCookie && locales.includes(localeCookie as Locale)
			? (localeCookie as Locale)
			: defaultLocale;

	// Determine whether the shell should surface onboarding shortcuts. Invited
	// contact-center workers should not see the setup flow once admins have
	// already established the workspace channels.
	let showGettingStarted = false;
	if (currentWorkspaceId) {
		try {
			const overview = await getSettingsOverview(currentWorkspaceId);
			showGettingStarted = shouldShowGettingStartedFlow({
				role: currentWorkspaceRole as WorkspaceMemberRole,
				onboardingComplete: overview.onboarding.complete,
				checklist: overview.onboarding.checklist,
			});
		} catch {
			// If the overview query fails (e.g. migration not applied in a given env),
			// default to hidden so we don't nag operators.
			showGettingStarted = false;
		}
	}

	// Build breadcrumb items — either from explicit prop or fallback to title.
	// "auto" mode defers to a client component that reads the pathname.
	const autoBreadcrumbs = breadcrumbs === "auto";
	const crumbItems: BreadcrumbCrumb[] = autoBreadcrumbs
		? []
		: (breadcrumbs ?? [{ label: title }]);

	return (
		<SidebarProvider defaultOpen>
			<CommandPaletteProvider>
				{authState.userId ? (
					<UserIdentify
						userId={authState.userId}
						email={authState.user?.email ?? null}
						workspaceId={currentWorkspaceId}
					/>
				) : null}
				<MargaretProvider
					environmentLabel={environmentLabel}
					// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
					currentWorkspace={currentWorkspaceInfo!}
					workspaces={workspaceInfoList}
					showGettingStarted={showGettingStarted}
					locale={locale}
					userDisplayName={currentUserDisplayName}
					userEmail={authState.user?.email ?? null}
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
								{autoBreadcrumbs ? (
									<AppShellBreadcrumbs />
								) : (
									<AppShellBreadcrumbs crumbs={crumbItems} />
								)}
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
