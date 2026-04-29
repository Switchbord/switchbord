import type { Metadata, Route } from "next";
import { notFound } from "next/navigation";
import { AgentConfigForm } from "@/components/agent-config-form";
import { AgentSubnav } from "@/components/agent-subnav";
import { AppShell } from "@/components/app-shell";
import { agentToFormState } from "@/lib/agent-form-state";
import { loadAgent } from "@/lib/load-agent";

export const metadata: Metadata = { title: "Agent Config" };

const AgentConfigPage = async ({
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
				{ label: "Config" },
			]}
			description={`Configure ${agent.name}'s behavior, model, and core prompt.`}
			title={agent.name}
		>
			<div className="flex flex-col gap-6">
				<AgentSubnav agentId={agent.id} />
				<AgentConfigForm agentId={agent.id} initial={agentToFormState(agent)} />
			</div>
		</AppShell>
	);
};

export default AgentConfigPage;
