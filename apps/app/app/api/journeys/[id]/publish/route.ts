import { validateJourneyGraph } from "@repo/domain";
import { NextResponse } from "next/server";
import { requireJourneyAccess } from "@/lib/journey-auth";
import { getJourneyDetail, publishJourney } from "@/lib/journey-store";

export const POST = async (
	_request: Request,
	{ params }: { params: Promise<{ id: string }> },
) => {
	try {
		const session = await requireJourneyAccess();
		const { id } = await params;

		const journey = await getJourneyDetail(session.workspaceId, id);
		if (!journey) {
			return NextResponse.json({ error: "not_found" }, { status: 404 });
		}

		const validation = validateJourneyGraph(journey.graph);
		if (!validation.ok) {
			return NextResponse.json(
				{
					error: "validation_failed",
					errors: validation.errors,
				},
				{ status: 422 },
			);
		}

		const published = await publishJourney({
			workspaceId: session.workspaceId,
			userId: session.userId,
			journeyId: id,
			graph: journey.graph,
		});

		return NextResponse.json({ ok: true, ...published });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		return NextResponse.json(
			{
				error: "publish_failed",
				detail: error instanceof Error ? error.message : "unknown",
			},
			{ status: 400 },
		);
	}
};
