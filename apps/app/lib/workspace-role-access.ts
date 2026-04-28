import type { WorkspaceMemberRole } from "@repo/domain";
import type { Route } from "next";

export type WorkspaceFeature =
	| "workspaceSettings"
	| "channelConfig"
	| "templateManagement"
	| "aiProviderConfig"
	| "developerConfig"
	| "apiKeys"
	| "customerData"
	| "billing"
	| "accessManagement"
	| "operations";

const FEATURE_ROLES = {
	workspaceSettings: new Set<WorkspaceMemberRole>(["owner", "admin"]),
	channelConfig: new Set<WorkspaceMemberRole>(["owner", "admin"]),
	templateManagement: new Set<WorkspaceMemberRole>(["owner", "admin"]),
	aiProviderConfig: new Set<WorkspaceMemberRole>(["owner", "admin"]),
	developerConfig: new Set<WorkspaceMemberRole>(["owner", "admin"]),
	apiKeys: new Set<WorkspaceMemberRole>(["owner", "admin"]),
	customerData: new Set<WorkspaceMemberRole>(["owner", "admin"]),
	billing: new Set<WorkspaceMemberRole>(["owner", "billing"]),
	accessManagement: new Set<WorkspaceMemberRole>(["owner", "admin"]),
	operations: new Set<WorkspaceMemberRole>(["owner", "admin"]),
} satisfies Record<WorkspaceFeature, ReadonlySet<WorkspaceMemberRole>>;

export const CONTACT_CENTER_ROLES = new Set<WorkspaceMemberRole>([
	"user",
	"member",
]);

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
