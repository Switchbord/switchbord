import { getStarterTemplate, STARTER_JOURNEYS } from "@repo/domain";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireJourneyAccess } from "@/lib/journey-auth";
import { createDraftJourney } from "@/lib/journey-store";

const bodySchema = z.object({
	templateKey: z.string().min(1),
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
			error: "journey_template_seed_failed",
			detail: error instanceof Error ? error.message : "unknown",
		},
		{ status: 400 },
	);
};

/**
 * POST /api/journeys/seed-template
 *
 * Clone a starter template graph into a new draft journey in the current
 * workspace. Returns the new journey id and the editor URL so the UI can
 * redirect straight into it.
 */
export const POST = async (request: Request) => {
	try {
		const session = await requireJourneyAccess();
		const raw = await request.json().catch(() => ({}));
		const { templateKey } = bodySchema.parse(raw);

		const template = getStarterTemplate(templateKey);
		if (!template) {
			return NextResponse.json(
				{
					error: "template_not_found",
					availableKeys: STARTER_JOURNEYS.map((t) => t.key),
				},
				{ status: 404 },
			);
		}

		// Deep clone so subsequent edits to the draft never mutate the shared
		// template object in memory.
		const graph = JSON.parse(JSON.stringify(template.graph));

		const journey = await createDraftJourney({
			workspaceId: session.workspaceId,
			userId: session.userId,
			name: template.name,
			description: template.description,
			trigger:
				template.graph.nodes[0]?.data.type === "trigger"
					? template.graph.nodes[0]?.data.config.event
					: "message.inbound",
			graph,
		});

		return NextResponse.json(
			{
				journeyId: journey.id,
				url: `/journeys/${journey.id}`,
				templateKey: template.key,
			},
			{ status: 201 },
		);
	} catch (error) {
		return errorResponse(error);
	}
};
