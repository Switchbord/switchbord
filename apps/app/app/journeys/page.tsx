import { listJourneys } from "@repo/database";
import { AppShell } from "@/components/app-shell";
import { JourneysWorkspace } from "@/components/journeys-workspace";
import { requireSettingsAccess } from "@/lib/settings-auth";

const JourneysPage = async () => {
	const { workspaceId } = await requireSettingsAccess();
	const journeys = await listJourneys(workspaceId);

	return (
		<AppShell
			description="Versioned trigger-driven automations that replace Charles journeys."
			title="Journeys"
		>
			<JourneysWorkspace initialJourneys={journeys} />
		</AppShell>
	);
};

export default JourneysPage;
