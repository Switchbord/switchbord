import type { WorkspaceMemberRole } from "@repo/domain";
import {
	getRequestAuth,
	getRequestOperatorAccess,
	preloadAppShellForPage,
} from "@/lib/request-scope";
import {
	hasWorkspaceFeatureAccess,
	type WorkspaceFeature,
} from "@/lib/workspace-role-access";

const allowedSettingsRoles = new Set<WorkspaceMemberRole>([
	"owner",
	"admin",
	"billing",
	"user",
	"member",
]);
const allowedAccessManagementRoles = new Set<WorkspaceMemberRole>([
	"owner",
	"admin",
]);
const allowedBillingRoles = new Set<WorkspaceMemberRole>(["owner", "billing"]);

type MembershipOptions = { readonly existingMembershipOnly: true };
/**
 * `preloadAppShell: false` for a page that renders no AppShell, so it does
 * not start AppShell's reads (see preloadAppShellForPage).
 */
type PageOptions = { readonly preloadAppShell?: false };

/**
 * Auth and access come from the request memo (BORD-1097), so a page, its
 * layout and AppShell resolve them once per render. In route handlers the
 * memo lasts one call (React cache() is a passthrough there), as before.
 */
const requireAuthorizedRole = async (
	allowedRoles: ReadonlySet<WorkspaceMemberRole>,
	options?: Partial<MembershipOptions> & PageOptions,
) => {
	const authState = await getRequestAuth();

	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await getRequestOperatorAccess({
		userId: authState.userId,
		existingMembershipOnly: options?.existingMembershipOnly,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
		userMetadata: authState.user?.user_metadata as Record<string, unknown>,
	});

	if (access.status !== "active" || !access.workspace?.id) {
		throw new Error("forbidden");
	}

	const role = access.role;

	if (!role || !allowedRoles.has(role)) {
		throw new Error("forbidden");
	}

	if (options?.preloadAppShell !== false) {
		preloadAppShellForPage({
			workspaceId: access.workspace.id,
			userId: authState.userId,
			email: authState.user?.email ?? null,
		});
	}

	return {
		role,
		userId: authState.userId,
		workspaceId: access.workspace.id,
	};
};

export const requireSettingsAccess = async (
	options?: MembershipOptions & PageOptions,
) => {
	return requireAuthorizedRole(allowedSettingsRoles, options);
};

export const requireWorkspaceFeatureAccess = async (
	feature: WorkspaceFeature,
	options?: Partial<MembershipOptions> & PageOptions,
) => {
	const session = await requireAuthorizedRole(allowedSettingsRoles, options);
	if (!hasWorkspaceFeatureAccess(session.role, feature)) {
		throw new Error("forbidden");
	}
	return session;
};

export const requireWorkspaceSettingsAccess = async () =>
	requireWorkspaceFeatureAccess("workspaceSettings");

export const requireChannelConfigAccess = async (options?: MembershipOptions) =>
	requireWorkspaceFeatureAccess("channelConfig", options);

export const requireTemplateManagementAccess = async (options?: PageOptions) =>
	requireWorkspaceFeatureAccess("templateManagement", options);

export const requireCampaignLaunchAccess = async () =>
	requireWorkspaceFeatureAccess("campaignLaunch");

export const requireAiProviderConfigAccess = async () =>
	requireWorkspaceFeatureAccess("aiProviderConfig");

export const requireDeveloperConfigAccess = async () =>
	requireWorkspaceFeatureAccess("developerConfig");

export const requireApiKeysAccess = async () =>
	requireWorkspaceFeatureAccess("apiKeys");

export const requireCustomerDataAccess = async () =>
	requireWorkspaceFeatureAccess("customerData");

export const requireContactManagementAccess = async () =>
	requireWorkspaceFeatureAccess("contactManagement");

export const requireContactDeletionAccess = async () =>
	requireWorkspaceFeatureAccess("contactDeletion");

export const requireContactImportAccess = async () =>
	requireWorkspaceFeatureAccess("contactImport");

export const requireContactBulkDestructiveAccess = async () =>
	requireWorkspaceFeatureAccess("contactBulkDestructive");

export const requireOperationsAccess = async () =>
	requireWorkspaceFeatureAccess("operations");

export const requireAccessManagementAccess = async () =>
	requireAuthorizedRole(allowedAccessManagementRoles);

export const requireBillingAccess = async () =>
	requireAuthorizedRole(allowedBillingRoles);
