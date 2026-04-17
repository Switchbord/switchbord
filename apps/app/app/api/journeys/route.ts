import { NextResponse } from "next/server";
import { z } from "zod";
import { requireJourneyAccess } from "@/lib/journey-auth";
import {
	createDraftJourney,
	listJourneysForWorkspace,
} from "@/lib/journey-store";

const createSchema = z.object({
	name: z.string().min(1).max(200).default("Untitled journey"),
	description: z.string().max(1000).optional(),
	trigger: z.string().max(200).optional(),
});

const errorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	return NextResponse.json(
		{
			error: "journey_request_failed",
			detail: error instanceof Error ? error.message : "unknown",
		},
		{ status: 400 },
	);
};

export const GET = async () => {
	try {
		const session = await requireJourneyAccess();
		const journeys = await listJourneysForWorkspace(session.workspaceId);
		return NextResponse.json({ journeys });
	} catch (error) {
		return errorResponse(error);
	}
};

export const POST = async (request: Request) => {
	try {
		const session = await requireJourneyAccess();
		const raw = await request.json().catch(() => ({}));
		const payload = createSchema.parse(raw);
		const journey = await createDraftJourney({
			workspaceId: session.workspaceId,
			userId: session.userId,
			name: payload.name,
			description: payload.description,
			trigger: payload.trigger,
		});
		return NextResponse.json({ journey }, { status: 201 });
	} catch (error) {
		return errorResponse(error);
	}
};
