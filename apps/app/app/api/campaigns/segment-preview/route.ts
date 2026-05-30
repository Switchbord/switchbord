import { createAdminClient, previewSegment } from "@repo/database";
import type { SegmentDefinition } from "@repo/domain";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";

const segmentFilterSchema = z.object({
	field: z.string().min(1),
	operator: z.enum(["equals", "contains", "starts_with", "gt", "lt", "in"]),
	value: z.union([z.string(), z.array(z.string())]),
});

const segmentPreviewSchema = z.object({
	filters: z.array(segmentFilterSchema).min(1).max(20),
	logic: z.enum(["and", "or"]),
});

/**
 * POST /api/campaigns/segment-preview
 * Returns a preview (count + sample contacts) for the given segment definition.
 * workspaceId is resolved from the authenticated session.
 */
export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const raw = await request.json().catch(() => ({}));
		const payload = segmentPreviewSchema.parse(raw) as SegmentDefinition;

		const admin = createAdminClient();
		const preview = await previewSegment(admin, workspaceId, payload);

		return NextResponse.json(preview);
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
		if (error instanceof Error && isSegmentFilterValidationError(error)) {
			return NextResponse.json(
				{ error: "validation_error", detail: error.message },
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

const isSegmentFilterValidationError = (error: Error): boolean =>
	/^(custom_fields|Unsupported segment operator)/.test(error.message);
