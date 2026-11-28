import { getRuntimeIdentity } from "@repo/database";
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
import {
	getRequestAuth,
	getRequestOperatorAccess,
	getRequestSettingsOverview,
	getRequestUserSettingsProfile,
	getRequestUserWorkspaces,
} from "@/lib/request-scope";
import type { WorkspaceInfo } from "@/lib/workspace-context";
import { AppShellBreadcrumbs } from "./app-shell-breadcrumbs";
import { CommandPalette } from "./command-palette";
import { CommandPaletteProvider } from "./command-palette-provider";
import { InboxCacheLifecycle } from "./inbox-cache-lifecycle";
import { MargaretProvider } from "./margaret-provider";
import { OnboardingRecoveryAlert } from "./onboarding-recovery-alert";
import { UserIdentify } from "./user-identify";
import { WorkspaceNameBadge } from "./workspace-name-badge";

const resolveWorkspaceLogoUrl = (
	workspace: WorkspaceContext | null | undefined,
) => {
	const loose = workspace as
		| (WorkspaceContext & {
				readonly logoUrl?: string | null;
				readonly logo_url?: string | null;
				readonly logo_thumb_url?: string | null;
				// Legacy workspaces.metadata.logoUrl, selected as a JSON path by
				// getUserWorkspacesFromSupabase.
				readonly metadata_logo_url?: string | null;
		  })
		| null
		| undefined;
	return (
		loose?.logoUrl ??
		loose?.logo_url ??
		loose?.logo_thumb_url ??
		loose?.metadata_logo_url ??
		null
	);
};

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
	// Only these two fields are rendered (BORD-1097 API-08).
	runtimeStatus?: Pick<RuntimeStatus, "buildVersion" | "environment">;
	workspaceContext?: WorkspaceContext;
	noPadding?: boolean;
}) => {
	// BORD-1097 (API-09): request-memoised, so a page that already resolved
	// auth/access/settings (e.g. /inbox) does not pay for them again here.
	const authState = await getRequestAuth();

	let currentWorkspaceId: string | null = workspaceContext?.id ?? null;
	let currentWorkspaceRole = "user";
	let resolvedWorkspaceContext = workspaceContext ?? null;
	let memberships: Array<{
		workspace: WorkspaceContext;
		role: string;
	}> = [];
	let currentWorkspaceInfo: WorkspaceInfo | null = null;
	let workspaceInfoList: WorkspaceInfo[] = [];
	let currentUserDisplayName = authState.user?.email ?? "Operator";

	if (authState.userId) {
		const access = await getRequestOperatorAccess({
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
		// Profile and memberships are independent reads (the /inbox page
		// preloads both). A profile failure falls back to the email as before.
		const [profileDisplayName, workspaceMemberships] = await Promise.all([
			getRequestUserSettingsProfile({
				workspaceId: access.workspace.id,
				userId: authState.userId,
				email: authState.user?.email ?? null,
			}).then(
				(profile) => profile.displayName,
				() => null,
			),
			getRequestUserWorkspaces(authState.userId),
		]);
		currentUserDisplayName =
			profileDisplayName ?? authState.user?.email ?? "Operator";
		memberships = workspaceMemberships;

		// Build WorkspaceInfo objects for the switcher
		currentWorkspaceInfo = {
			id: access.workspace.id,
			slug: access.workspace.slug,
			name: access.workspace.name,
			role: currentWorkspaceRole,
			logoUrl: resolveWorkspaceLogoUrl(access.workspace),
		};

		workspaceInfoList = memberships.map((m) => ({
			id: m.workspace.id,
			slug: m.workspace.slug,
			name: m.workspace.name,
			role: m.role,
			logoUrl: resolveWorkspaceLogoUrl(m.workspace),
		}));
	}

	if (!resolvedWorkspaceContext) {
		redirect("/sign-in" as Route);
	}

	// Build + environment come from env; no count queries (BORD-1097 API-08).
	const resolvedRuntimeStatus = runtimeStatus ?? getRuntimeIdentity();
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
			const overview = await getRequestSettingsOverview(currentWorkspaceId);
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
		<SidebarProvider className="public-beta-shell" defaultOpen={false}>
			<CommandPaletteProvider>
				{authState.userId ? (
					<UserIdentify
						userId={authState.userId}
						email={authState.user?.email ?? null}
						workspaceId={currentWorkspaceId}
					/>
				) : null}
				{/*
					BORD-512 P2-B / BORD-785: clear the inbox Dexie cache for
					the previous (workspaceId, userId) tuple on auth state
					transitions and workspace switches, plus a cold-mount
					best-effort prune pass.

					Rendered UNCONDITIONALLY (not gated on authState.userId)
					so the Supabase auth listener is attached for the full
					AppShell lifetime. Removes a misleading conditional
					that suggested the listener needed userId to be live;
					it does not. The hook tolerates a null userId /
					workspaceId tuple — the prop-driven effects bail
					before doing anything; Effect 2 attaches the auth
					listener as intended. Hardens against future
					refactors that could leave the listener detached at
					the moment SIGNED_OUT fires.
				*/}
				<InboxCacheLifecycle
					userId={authState.userId}
					workspaceId={currentWorkspaceId}
				/>
				<MargaretProvider
					environmentLabel={environmentLabel}
					// biome-ignore lint/style/noNonNullAssertion: justified non-null assertion
					currentWorkspace={currentWorkspaceInfo!}
					workspaces={workspaceInfoList}
					showGettingStarted={showGettingStarted}
					locale={locale}
					userDisplayName={currentUserDisplayName}
					userEmail={authState.user?.email ?? null}
					buildVersion={resolvedRuntimeStatus.buildVersion}
				>
					<SidebarInset className="public-beta-inset">
						<header className="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-border/70 bg-card/85 px-4 backdrop-blur-xl supports-[backdrop-filter]:bg-card/70">
							{/* v0.18.54: align the menu-collapse trigger with the conversation-pane filter icons below (which sit at x=8 inside a w-12 p-2 left rail). The header has px-4 (16px), so -ml-2 (-8px) starts the trigger at 16-8 = x=8. The size-8 trigger then ends at x=8+32 = 40, and gap-2 (8px) lands the vertical separator at x=48 — the right border of the w-12 icon rail. -mr-1 keeps the previous tightened spacing to the workspace badge. */}
							<div className="flex items-center gap-2 -ml-2 -mr-1">
								<SidebarTrigger className="size-8 [&_svg]:size-4" />
								<Separator className="h-4" orientation="vertical" />
							</div>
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
							{actions ? (
								<div className="flex items-center gap-2">{actions}</div>
							) : null}
						</header>
						{noPadding ? (
							<div className="flex flex-col flex-1 min-h-0 overflow-hidden">
								{children}
							</div>
						) : (
							<div className="min-h-0 flex-1 overflow-y-auto">
								<OnboardingRecoveryAlert />
								<div className="mx-auto flex w-full max-w-[1600px] flex-col gap-6 px-4 py-6 md:px-6">
									{children}
								</div>
							</div>
						)}
					</SidebarInset>
					<CommandPalette />
				</MargaretProvider>
			</CommandPaletteProvider>
		</SidebarProvider>
	);
};
