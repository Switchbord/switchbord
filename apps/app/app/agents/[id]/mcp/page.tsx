import type { Metadata, Route } from "next";
import { notFound } from "next/navigation";
import { AgentMcpEditor } from "@/components/agent-mcp-editor";
import { AgentSubnav } from "@/components/agent-subnav";
import { AppShell } from "@/components/app-shell";
import { loadAgent } from "@/lib/load-agent";

export const metadata: Metadata = { title: "Agent MCP Servers" };

const AgentMcpPage = async ({
	params,
}: {
	params: Promise<{ id: string }>;
}) => {
	const { id } = await params;
	const agent = await loadAgent(id);
	if (!agent) {
		notFound();
	}

	return (
		<AppShell
			breadcrumbs={[
				{ label: "Agents", href: "/agents" as Route },
				{ label: agent.name, href: `/agents/${agent.id}` as Route },
				{ label: "MCP Servers" },
			]}
			description={`External MCP servers ${agent.name} can reach.`}
			title={agent.name}
		>
			<div className="flex flex-col gap-6">
				<AgentSubnav agentId={agent.id} />
				<AgentMcpEditor
					agentId={agent.id}
					initialServers={agent.mcp_servers ?? []}
				/>
			</div>
		</AppShell>
	);
};

export default AgentMcpPage;
