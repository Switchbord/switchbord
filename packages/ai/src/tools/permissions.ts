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
	// BORD-321: CRM tools (read-only)
	{ toolName: "findContactByEmailOrPhone", minRole: "viewer" },
	{ toolName: "searchContactsByName", minRole: "viewer" },
	{ toolName: "listContactConversations", minRole: "viewer" },
	{ toolName: "knowledgeBaseSearch", minRole: "viewer" },
	// Mutation tools: operator+
	{ toolName: "draftMessage", minRole: "operator" },
	{ toolName: "sendMessage", minRole: "operator" },
	{ toolName: "sendInteractiveMessage", minRole: "operator" },
	{ toolName: "sendMediaMessage", minRole: "operator" },
	{ toolName: "updateContact", minRole: "operator" },
	{ toolName: "tagContacts", minRole: "operator" },
	{ toolName: "createTemplate", minRole: "operator" },
	{ toolName: "generateTemplate", minRole: "operator" },
	// BORD-321: CRM mutation tools
	{ toolName: "upsertContact", minRole: "operator" },
	{ toolName: "recordContactNote", minRole: "operator" },
	// High-impact tools: admin only
	{ toolName: "planAndExecute", minRole: "admin" },
	{ toolName: "createCampaign", minRole: "admin" },
	{ toolName: "deleteCampaign", minRole: "admin" },
	{ toolName: "createJourney", minRole: "admin" },
	// BORD-328: Workspace memory — admin-only writes, approval-gated.
	{ toolName: "writeWorkspaceMemory", minRole: "admin" },
	// BORD-322: ElevenLabs KB sync — admin-only, approval-gated.
	{ toolName: "syncElevenLabsKnowledge", minRole: "admin" },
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
	return perm?.minRole ?? "operator"; // default to operator if unknown tool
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

// ---------------------------------------------------------------------------
// BORD-236: Throwing assertion variant
// ---------------------------------------------------------------------------

/** Error thrown when a user lacks permission to use a tool. */
export class ToolAccessDeniedError extends Error {
	readonly toolName: string;
	readonly userRole: ToolAccessRole;
	readonly minRole: ToolAccessRole;

	constructor(userRole: ToolAccessRole, toolName: string) {
		const minRole = getMinRole(toolName);
		const minLabel = minRole === "admin" ? "admin" : `${minRole}+`;
		super(
			`Permission denied. Your role (${userRole}) does not allow this action. Required: ${minLabel}.`,
		);
		this.name = "ToolAccessDeniedError";
		this.toolName = toolName;
		this.userRole = userRole;
		this.minRole = minRole;
	}
}

/**
 * Assert tool access — throws a descriptive `ToolAccessDeniedError` if the
 * actor's role does not meet the tool's minimum required role.
 *
 * @param userRole  The actor's resolved ToolAccessRole.
 * @param toolName  The name of the tool being accessed.
 * @throws {ToolAccessDeniedError} if access is denied.
 */
export function assertToolAccess(
	userRole: ToolAccessRole,
	toolName: string,
): void {
	if (!hasToolAccess(userRole, toolName)) {
		throw new ToolAccessDeniedError(userRole, toolName);
	}
}

// ---------------------------------------------------------------------------
// BORD-236: Workspace-scoping error
// ---------------------------------------------------------------------------

/** Error thrown when a tool input workspaceId doesn't match the session workspace. */
export class WorkspaceScopeError extends Error {
	constructor(sessionWorkspaceId: string, toolWorkspaceId: string) {
		super(
			`Workspace scope violation: tool requested workspace "${toolWorkspaceId}" but session is scoped to "${sessionWorkspaceId}". Cross-workspace operations are not allowed.`,
		);
		this.name = "WorkspaceScopeError";
	}
}

/**
 * Assert that a tool's workspaceId input matches the session workspace.
 * Prevents cross-workspace data access.
 *
 * @param sessionWorkspaceId  The workspaceId from the user's session / factory closure.
 * @param toolWorkspaceId     The workspaceId provided in the tool's input.
 * @throws {WorkspaceScopeError} if the IDs don't match.
 */
export function assertWorkspaceScope(
	sessionWorkspaceId: string,
	toolWorkspaceId: string,
): void {
	if (toolWorkspaceId !== sessionWorkspaceId) {
		throw new WorkspaceScopeError(sessionWorkspaceId, toolWorkspaceId);
	}
}

// ---------------------------------------------------------------------------
// BORD-236: Role resolution with caching
// ---------------------------------------------------------------------------

/** Cache for role lookups within a single tool execution lifetime. */
const roleCache = new Map<string, ToolAccessRole>();

/**
 * Resolve the user's role in a workspace, with caching for the tool
 * execution lifetime. Queries the `workspace_members` table for the
 * actorUserId + workspaceId pair.
 *
 * @returns The resolved ToolAccessRole.
 * @throws {Error} if the user is not a member of the workspace.
 */
export async function resolveWorkspaceRole(
	userId: string,
	workspaceId: string,
): Promise<ToolAccessRole> {
	const cacheKey = `${userId}:${workspaceId}`;
	const cached = roleCache.get(cacheKey);
	if (cached !== undefined) {
		return cached;
	}

	const { getWorkspaceRole } = await import("@repo/database");
	const dbRole = await getWorkspaceRole(userId, workspaceId);

	if (!dbRole) {
		throw new Error(
			`Access denied: user "${userId}" is not a member of workspace "${workspaceId}".`,
		);
	}

	const toolRole = mapDbRoleToToolRole(dbRole);
	roleCache.set(cacheKey, toolRole);

	// Auto-evict after 5 minutes to prevent unbounded growth
	setTimeout(() => roleCache.delete(cacheKey), 5 * 60 * 1000);

	return toolRole;
}
