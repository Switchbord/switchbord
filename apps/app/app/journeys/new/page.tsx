import { requireJourneyAccess } from "@/lib/journey-auth";
import { createDraftJourney } from "@/lib/journey-store";
import type { Route } from "next";
import { redirect } from "next/navigation";

const NewJourneyPage = async () => {
	let session: Awaited<ReturnType<typeof requireJourneyAccess>>;
	try {
		session = await requireJourneyAccess();
	} catch {
		redirect("/journeys" as Route);
	}

	const journey = await createDraftJourney({
		workspaceId: session.workspaceId,
		userId: session.userId,
		name: "Untitled journey",
	});

	redirect(`/journeys/${journey.id}` as Route);
};

export default NewJourneyPage;
