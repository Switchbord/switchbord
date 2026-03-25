import { listJourneys } from "@repo/database";
import { AppShell } from "@/components/app-shell";
import { JourneysWorkspace } from "@/components/journeys-workspace";

const JourneysPage = async () => {
	const journeys = await listJourneys();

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
