import { AgentExecutionsPanel } from "@/components/agent-executions-panel";
import { AppShell } from "@/components/app-shell";
import { requireSettingsAccess } from "@/lib/settings-auth";

export default async function OperationsAgentRunsPage() {
	await requireSettingsAccess();
	return (
		<AppShell
			description="View and monitor agent execution runs."
			title="Agent Runs"
		>
			<AgentExecutionsPanel />
		</AppShell>
	);
}
