import { auth } from "@repo/auth/server";
import type { WorkspaceMemberRole } from "@repo/domain";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";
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

const requireAuthorizedRole = async (
	allowedRoles: ReadonlySet<WorkspaceMemberRole>,
	options?: MembershipOptions,
) => {
	const authState = await auth();

	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await resolveOperatorWorkspaceAccessForRequest({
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

	return {
		role,
		userId: authState.userId,
		workspaceId: access.workspace.id,
	};
};

export const requireSettingsAccess = async () => {
	return requireAuthorizedRole(allowedSettingsRoles);
};

export const requireWorkspaceFeatureAccess = async (
	feature: WorkspaceFeature,
	options?: MembershipOptions,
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

export const requireTemplateManagementAccess = async () =>
	requireWorkspaceFeatureAccess("templateManagement");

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
