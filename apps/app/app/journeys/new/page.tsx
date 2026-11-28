import type { Route } from "next";
import { redirect } from "next/navigation";
import { requireJourneyAccess } from "@/lib/journey-auth";
import { createDraftJourney } from "@/lib/journey-store";

const NewJourneyPage = async () => {
	let session: Awaited<ReturnType<typeof requireJourneyAccess>>;
	try {
		// Redirects straight to the new draft: no AppShell to preload for.
		session = await requireJourneyAccess({ preloadAppShell: false });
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
