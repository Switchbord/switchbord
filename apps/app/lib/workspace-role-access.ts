import type { WorkspaceMemberRole } from "@repo/domain";
import type { Route } from "next";

export type WorkspaceFeature =
	| "workspaceSettings"
	| "channelConfig"
	| "templateManagement"
	| "campaignLaunch"
	| "aiProviderConfig"
	| "developerConfig"
	| "apiKeys"
	| "customerData"
	| "contactManagement"
	| "contactDeletion"
	| "contactImport"
	| "contactBulkDestructive"
	| "billing"
	| "accessManagement"
	| "operations";

const CONTACT_CENTER_ROLES_ARRAY = ["user", "member"] as const;
const ADMIN_ROLES = ["owner", "admin"] as const;
const OPERATOR_ROLES = [
	"owner",
	"admin",
	...CONTACT_CENTER_ROLES_ARRAY,
] as const;

const FEATURE_ROLES = {
	workspaceSettings: new Set<WorkspaceMemberRole>(ADMIN_ROLES),
	channelConfig: new Set<WorkspaceMemberRole>(ADMIN_ROLES),
	templateManagement: new Set<WorkspaceMemberRole>(ADMIN_ROLES),
	campaignLaunch: new Set<WorkspaceMemberRole>(ADMIN_ROLES),
	aiProviderConfig: new Set<WorkspaceMemberRole>(ADMIN_ROLES),
	developerConfig: new Set<WorkspaceMemberRole>(ADMIN_ROLES),
	apiKeys: new Set<WorkspaceMemberRole>(ADMIN_ROLES),
	customerData: new Set<WorkspaceMemberRole>(ADMIN_ROLES),
	contactManagement: new Set<WorkspaceMemberRole>(OPERATOR_ROLES),
	contactDeletion: new Set<WorkspaceMemberRole>(ADMIN_ROLES),
	contactImport: new Set<WorkspaceMemberRole>(OPERATOR_ROLES),
	contactBulkDestructive: new Set<WorkspaceMemberRole>(ADMIN_ROLES),
	billing: new Set<WorkspaceMemberRole>(["owner", "billing"]),
	accessManagement: new Set<WorkspaceMemberRole>(ADMIN_ROLES),
	operations: new Set<WorkspaceMemberRole>(ADMIN_ROLES),
} satisfies Record<WorkspaceFeature, ReadonlySet<WorkspaceMemberRole>>;

export const CONTACT_CENTER_ROLES = new Set<WorkspaceMemberRole>(
	CONTACT_CENTER_ROLES_ARRAY,
);

export const DEFAULT_MEMBER_ROUTE = "/inbox" as Route;
export const DEFAULT_ADMIN_ROUTE = "/settings/general" as Route;

export const hasWorkspaceFeatureAccess = (
	role: WorkspaceMemberRole | null | undefined,
	feature: WorkspaceFeature,
): boolean => Boolean(role && FEATURE_ROLES[feature].has(role));

export const hasAnyWorkspaceFeatureAccess = (
	role: WorkspaceMemberRole | null | undefined,
	features: readonly WorkspaceFeature[],
): boolean =>
	features.some((feature) => hasWorkspaceFeatureAccess(role, feature));

export const isContactCenterRole = (
	role: WorkspaceMemberRole | null | undefined,
): boolean => Boolean(role && CONTACT_CENTER_ROLES.has(role));

export const requireFeatureRole = (
	role: WorkspaceMemberRole | null | undefined,
	feature: WorkspaceFeature,
): asserts role is WorkspaceMemberRole => {
	if (!hasWorkspaceFeatureAccess(role, feature)) {
		throw new Error("forbidden");
	}
};
