import type { Route } from "next";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { JourneyEditorShell } from "@/components/journey-editor/journey-editor-shell";
import { requireJourneyAccess } from "@/lib/journey-auth";
import { getJourneyDetail } from "@/lib/journey-store";

type JourneyEditorPageProps = {
	params: Promise<{ id: string }>;
};

const JourneyEditorPage = async ({ params }: JourneyEditorPageProps) => {
	let session: Awaited<ReturnType<typeof requireJourneyAccess>>;
	try {
		session = await requireJourneyAccess();
	} catch {
		redirect("/journeys" as Route);
	}

	const { id } = await params;
	const journey = await getJourneyDetail(session.workspaceId, id);
	if (!journey) {
		redirect("/journeys" as Route);
	}

	return (
		<AppShell
			title={journey.name}
			description="Design and publish this journey graph."
			breadcrumbs={[
				{ label: "Journeys", href: "/journeys" as Route },
				{ label: journey.name },
			]}
			noPadding
		>
			<JourneyEditorShell journey={journey} />
		</AppShell>
	);
};

export default JourneyEditorPage;
