import type { Metadata, Route } from "next";
import { notFound } from "next/navigation";
import { AgentSubnav } from "@/components/agent-subnav";
import { AgentToolsEditor } from "@/components/agent-tools-editor";
import { AppShell } from "@/components/app-shell";
import { loadAgent } from "@/lib/load-agent";

export const metadata: Metadata = { title: "Agent Tools" };

const AgentToolsPage = async ({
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
				{ label: "Tools" },
			]}
			description={`Tools available to ${agent.name} during conversations.`}
			title={agent.name}
		>
			<div className="flex flex-col gap-6">
				<AgentSubnav agentId={agent.id} />
				<AgentToolsEditor
					agentId={agent.id}
					initialEnabledTools={agent.enabled_tools ?? []}
				/>
			</div>
		</AppShell>
	);
};

export default AgentToolsPage;
