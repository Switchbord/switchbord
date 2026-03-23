import { listJourneys } from "@repo/database";
import {
	Card,
	CardContent,
	CardHeader,
	CardTitle,
} from "@repo/design-system/components/ui/card";
import { AppShell } from "@/components/app-shell";

const JourneysPage = async () => {
	const journeys = await listJourneys();

	return (
		<AppShell
			description="Versioned trigger-driven automations that replace Charles journeys."
			title="Journeys"
		>
			<Card>
				<CardHeader>
					<CardTitle>Journey Definitions</CardTitle>
				</CardHeader>
				<CardContent className="space-y-4">
					{journeys.map((journey) => (
						<div
							className="grid gap-2 rounded-xl border p-4 md:grid-cols-4"
							key={journey.id}
						>
							<div>
								<div className="font-medium">{journey.name}</div>
								<div className="text-sm text-muted-foreground">
									Trigger: {journey.trigger}
								</div>
							</div>
							<div className="text-sm text-muted-foreground">
								Version: {journey.version}
							</div>
							<div className="text-sm text-muted-foreground">
								{journey.status}
							</div>
							<div className="text-sm text-muted-foreground">
								{journey.lastPublishedAt
									? new Date(journey.lastPublishedAt).toLocaleString()
									: "Unpublished"}
							</div>
						</div>
					))}
				</CardContent>
			</Card>
		</AppShell>
	);
};

export default JourneysPage;
