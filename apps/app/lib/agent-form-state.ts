import type { AgentRow } from "@/app/agents/page";
import type { AgentFormState } from "@/components/agent-config-form";
import {
	metadataRecordFromAgent,
	responseAgentSettingsFromAgent,
} from "./response-agent-activation";

export const agentToFormState = (agent: AgentRow): AgentFormState => ({
	name: agent.name,
	description: agent.description ?? "",
	system_prompt: agent.system_prompt,
	model: agent.model,
	temperature: agent.temperature,
	max_tokens: agent.max_tokens,
	is_active: agent.is_active,
	implementer_enabled: agent.implementer_enabled ?? false,
	enabled_tools: agent.enabled_tools ?? [],
	mcp_servers: agent.mcp_servers ?? [],
	metadata: metadataRecordFromAgent(agent),
	response_agent: responseAgentSettingsFromAgent(agent),
});
