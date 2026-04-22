import { EmptyState } from "@repo/design-system/components/empty-state";
import { PlayCircleIcon } from "lucide-react";
import type { Metadata, Route } from "next";
import { notFound } from "next/navigation";
import { AgentSubnav } from "@/components/agent-subnav";
import { AppShell } from "@/components/app-shell";
import { loadAgent } from "@/lib/load-agent";

export const metadata: Metadata = { title: "Agent Runs" };

const AgentRunsPage = async ({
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
				{ label: "Runs" },
			]}
			description={`Recent and historical executions of ${agent.name}.`}
			title={agent.name}
		>
			<div className="flex flex-col gap-6">
				<AgentSubnav agentId={agent.id} />
				<EmptyState
					icon={PlayCircleIcon}
					title="Coming soon"
					description="Per-agent run history and traces are on the way. In the meantime, check the workspace-wide view under Operations › Agent Runs."
					action={{
						label: "Open Agent Runs",
						href: "/operations/agent-runs",
					}}
				/>
			</div>
		</AppShell>
	);
};

export default AgentRunsPage;
