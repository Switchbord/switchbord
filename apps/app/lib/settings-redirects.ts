import type { Route } from "next";
import type { WorkspaceMemberRole } from "@repo/domain";
import { hasWorkspaceFeatureAccess } from "@/lib/workspace-role-access";

export const defaultSettingsRouteForRole = (
	role: WorkspaceMemberRole | null | undefined,
): Route => {
	if (hasWorkspaceFeatureAccess(role, "workspaceSettings")) {
		return "/settings/general" as Route;
	}
	if (hasWorkspaceFeatureAccess(role, "billing")) {
		return "/settings/billing" as Route;
	}
	if (hasWorkspaceFeatureAccess(role, "channelConfig")) {
		return "/settings/integrations/channels" as Route;
	}
	if (hasWorkspaceFeatureAccess(role, "apiKeys")) {
		return "/settings/integrations/api-keys" as Route;
	}
	return "/inbox" as Route;
};
