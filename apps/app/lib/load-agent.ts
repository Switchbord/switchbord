import { createAdminClient } from "@repo/database";
import type { AgentRow } from "@/app/agents/page";
import { requireSettingsAccess } from "@/lib/settings-auth";

/**
 * Server-side loader for a single agent by id, scoped to the caller's
 * workspace. Returns null if not found.
 */
export const loadAgent = async (agentId: string): Promise<AgentRow | null> => {
	const { workspaceId } = await requireSettingsAccess();
	const admin = createAdminClient();

	const { data, error } = await admin
		.from("ai_agents")
		.select(
			"id, name, description, system_prompt, model, temperature, max_tokens, is_active, implementer_enabled, enabled_tools, mcp_servers, metadata, created_at, updated_at",
		)
		.eq("workspace_id", workspaceId)
		.eq("id", agentId)
		.maybeSingle();

	if (error) {
		console.error("[load-agent] failed:", error.message);
		return null;
	}

	return (data ?? null) as unknown as AgentRow | null;
};
