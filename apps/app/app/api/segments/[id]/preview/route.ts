import { createAdminClient, getSegmentPreview } from "@repo/database";
import type { SegmentDefinition } from "@repo/domain";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireCustomerDataAccess } from "@/lib/settings-auth";

const segmentFilterSchema = z.object({
	field: z.string().min(1),
	operator: z.enum(["equals", "contains", "starts_with", "gt", "lt", "in"]),
	value: z.union([z.string(), z.array(z.string())]),
});

const segmentDefinitionSchema = z.object({
	filters: z.array(segmentFilterSchema).min(0).max(20),
	logic: z.enum(["and", "or"]),
});

/**
 * GET /api/segments/[id]/preview
 *
 * Returns { count, contacts: { id, name, phone }[] } for the segment.
 *
 * The `[id]` URL parameter is reserved for persisted segments in a future
 * iteration. For now the segment definition is supplied via a `definition`
 * query parameter (URL-encoded JSON).
 */
export const GET = async (
	_request: Request,
	{ params }: { params: Promise<{ id: string }> },
) => {
	try {
		const { workspaceId } = await requireCustomerDataAccess();
		const { id: _segmentId } = await params;

		// Parse segment definition from query parameter
		const url = new URL(_request.url);
		const definitionParam = url.searchParams.get("definition");

		if (!definitionParam) {
			return NextResponse.json(
				{
					error: "missing_definition",
					detail:
						"Provide a URL-encoded JSON `definition` query parameter with the segment definition.",
				},
				{ status: 400 },
			);
		}

		let rawDefinition: unknown;
		try {
			rawDefinition = JSON.parse(decodeURIComponent(definitionParam));
		} catch {
			return NextResponse.json(
				{
					error: "invalid_definition",
					detail: "Could not parse definition as JSON.",
				},
				{ status: 400 },
			);
		}

		const segment = segmentDefinitionSchema.parse(
			rawDefinition,
		) as SegmentDefinition;

		const admin = createAdminClient();
		const preview = await getSegmentPreview(admin, workspaceId, segment);

		return NextResponse.json({
			count: preview.count,
			contacts: preview.contacts,
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (error instanceof z.ZodError) {
			return NextResponse.json(
				{ error: "validation_error", issues: error.issues },
				{ status: 400 },
			);
		}
		captureException(error);
		return NextResponse.json(
			{
				error: "segment_preview_failed",
				detail: error instanceof Error ? error.message : "unknown",
			},
			{ status: 500 },
		);
	}
};
