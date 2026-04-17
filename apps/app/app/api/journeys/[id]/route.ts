import { journeyGraphSchema } from "@repo/domain";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireJourneyAccess } from "@/lib/journey-auth";
import {
	deleteJourney,
	getJourneyDetail,
	updateJourneyGraph,
} from "@/lib/journey-store";

const updateSchema = z.object({
	name: z.string().min(1).max(200).optional(),
	description: z.string().max(1000).optional(),
	graph: journeyGraphSchema,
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

export const GET = async (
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
		return NextResponse.json({ journey });
	} catch (error) {
		return errorResponse(error);
	}
};

export const PUT = async (
	request: Request,
	{ params }: { params: Promise<{ id: string }> },
) => {
	try {
		const session = await requireJourneyAccess();
		const { id } = await params;
		const payload = updateSchema.parse(await request.json());
		const journey = await updateJourneyGraph({
			workspaceId: session.workspaceId,
			userId: session.userId,
			journeyId: id,
			graph: payload.graph,
			name: payload.name,
			description: payload.description,
		});
		return NextResponse.json({ journey });
	} catch (error) {
		return errorResponse(error);
	}
};

export const DELETE = async (
	_request: Request,
	{ params }: { params: Promise<{ id: string }> },
) => {
	try {
		const session = await requireJourneyAccess();
		const { id } = await params;
		await deleteJourney(session.workspaceId, id);
		return NextResponse.json({ deleted: true });
	} catch (error) {
		return errorResponse(error);
	}
};
