import { createAdminClient } from "@repo/database";
import type { Metadata } from "next";
import { AppShell } from "@/components/app-shell";
import { AgentsWorkspace } from "@/components/agents-workspace";
import { requireSettingsAccess } from "@/lib/settings-auth";

export const metadata: Metadata = { title: "Agents" };

export type AgentRow = {
	id: string;
	name: string;
	description: string | null;
	system_prompt: string;
	model: string;
	temperature: number;
	max_tokens: number;
	is_active: boolean;
	created_at: string;
	updated_at: string;
};

const AgentsPage = async () => {
	const { workspaceId } = await requireSettingsAccess();
	const admin = createAdminClient();

	const { data, error } = await admin
		.from("ai_agents")
		.select(
			"id, name, description, system_prompt, model, temperature, max_tokens, is_active, created_at, updated_at",
		)
		.eq("workspace_id", workspaceId)
		.order("created_at", { ascending: true });

	if (error) {
		console.error("[agents-page] Failed to fetch agents:", error.message);
	}

	const agents = (data ?? []) as AgentRow[];

	return (
		<AppShell
			description="Create and manage AI agents with custom system prompts."
			title="Agents"
		>
			<AgentsWorkspace initialAgents={agents} />
		</AppShell>
	);
};

export default AgentsPage;
