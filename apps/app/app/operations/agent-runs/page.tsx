import { AgentExecutionsPanel } from "@/components/agent-executions-panel";
import { AppShell } from "@/components/app-shell";
import { deriveBreadcrumbs } from "@/lib/derive-breadcrumbs";
import { requireOperationsAccess } from "@/lib/settings-auth";

export default async function OperationsAgentRunsPage() {
	await requireOperationsAccess();
	return (
		<AppShell
			breadcrumbs={deriveBreadcrumbs("/operations/agent-runs")}
			description="View and monitor agent execution runs."
			title="Agent Runs"
		>
			<AgentExecutionsPanel />
		</AppShell>
	);
}
