/**
 * BORD-236: Tool permission & workspace-scoping layer.
 *
 * Every mutation tool must call `assertToolAccess` before executing.
 * The permission map defines the minimum role required for each tool.
 */

// ---------------------------------------------------------------------------
// Tool access roles & permission map
// ---------------------------------------------------------------------------

export type ToolAccessRole = "admin" | "operator" | "viewer";

export interface ToolPermission {
	toolName: string;
	minRole: ToolAccessRole; // minimum role required
}

/** Permission map: defines the minimum ToolAccessRole for every named tool. */
const TOOL_PERMISSIONS: ToolPermission[] = [
	// Read-only tools: viewer+
	{ toolName: "searchConversations", minRole: "viewer" },
	{ toolName: "getContactDetails", minRole: "viewer" },
	{ toolName: "getUsageStats", minRole: "viewer" },
	{ toolName: "openSetupGuide", minRole: "viewer" },
	{ toolName: "explainFeature", minRole: "viewer" },
	// Mutation tools: operator+
	{ toolName: "draftMessage", minRole: "operator" },
	{ toolName: "sendMessage", minRole: "operator" },
	{ toolName: "sendInteractiveMessage", minRole: "operator" },
	{ toolName: "sendMediaMessage", minRole: "operator" },
	{ toolName: "updateContact", minRole: "operator" },
	{ toolName: "tagContacts", minRole: "operator" },
	{ toolName: "createTemplate", minRole: "operator" },
	// High-impact tools: admin only
	{ toolName: "createCampaign", minRole: "admin" },
	{ toolName: "generateTemplate", minRole: "admin" },
	{ toolName: "createJourney", minRole: "admin" },
];

const ROLE_HIERARCHY: Record<ToolAccessRole, number> = {
	viewer: 0,
	operator: 1,
	admin: 2,
};

// ---------------------------------------------------------------------------
// Mapping from database workspace member roles → tool access roles
// ---------------------------------------------------------------------------

/**
 * Map a database workspace member role (from the `workspace_members` table)
 * to the simplified ToolAccessRole used by the permission layer.
 *
 * DB roles:  owner | admin | billing | user | agent | analyst | developer | viewer
 * Tool roles: admin | operator | viewer
 */
export const mapDbRoleToToolRole = (dbRole: string): ToolAccessRole => {
	switch (dbRole) {
		case "owner":
		case "admin":
			return "admin";
		case "agent":
		case "developer":
		case "billing":
			return "operator";
		case "user":
		case "analyst":
		case "viewer":
		default:
			return "viewer";
	}
};

// ---------------------------------------------------------------------------
// Permission helpers
// ---------------------------------------------------------------------------

/** Get the minimum ToolAccessRole required for a given tool name. */
export function getMinRole(toolName: string): ToolAccessRole {
	const perm = TOOL_PERMISSIONS.find((p) => p.toolName === toolName);
	return perm?.minRole ?? "admin"; // default to admin if unknown tool
}

/** Check whether a user's ToolAccessRole grants access to a tool. */
export function hasToolAccess(userRole: ToolAccessRole, toolName: string): boolean {
	const minRole = getMinRole(toolName);
	return (ROLE_HIERARCHY[userRole] ?? -1) >= ROLE_HIERARCHY[minRole];
}

/**
 * Assert tool access, returning a permission-denied result if access is
 * denied, or `null` if access is granted. The caller can early-return the
 * denied result from the tool execute function.
 */
export function denyIfNoAccess(
	userRole: ToolAccessRole,
	toolName: string,
): { error: string } | null {
	if (hasToolAccess(userRole, toolName)) {
		return null;
	}
	const minRole = getMinRole(toolName);
	const minLabel =
		minRole === "admin" ? "admin" : `${minRole}+`;
	return {
		error: `Permission denied. Your role (${userRole}) does not allow this action. Required: ${minLabel}.`,
	};
}
