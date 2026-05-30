import { createAdminClient } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireContactImportAccess } from "@/lib/settings-auth";

export const runtime = "nodejs";

type Params = { id: string };

const errorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	captureException(error);
	return NextResponse.json(
		{
			error: "contact_import_status_failed",
			detail: error instanceof Error ? error.message : "unknown",
		},
		{ status: 500 },
	);
};

/**
 * GET /api/contacts/import/[id]
 * Return the progress + status of a contact CSV import job.
 */
export const GET = async (
	_request: Request,
	context: { params: Promise<Params> },
) => {
	try {
		const { workspaceId } = await requireContactImportAccess();
		const { id } = await context.params;

		const admin = createAdminClient();
		// biome-ignore lint/suspicious/noExplicitAny: contact_import_jobs pending generated-types refresh
		const result = await (admin as any)
			.from("contact_import_jobs")
			.select(
				"id, workspace_id, status, total_rows, processed_rows, successful_rows, failed_rows, error_report, last_error, original_filename, created_at, started_at, completed_at",
			)
			.eq("id", id)
			.eq("workspace_id", workspaceId)
			.maybeSingle();

		if (result.error) {
			captureException(result.error);
			return NextResponse.json(
				{ error: "contact_import_status_failed", detail: result.error.message },
				{ status: 500 },
			);
		}
		if (!result.data) {
			return NextResponse.json(
				{ error: "contact_import_not_found" },
				{ status: 404 },
			);
		}

		const row = result.data;
		return NextResponse.json({
			id: row.id,
			status: row.status,
			totalRows: row.total_rows,
			processedRows: row.processed_rows,
			successfulRows: row.successful_rows,
			failedRows: row.failed_rows,
			errorReport: row.error_report ?? [],
			lastError: row.last_error,
			originalFilename: row.original_filename,
			createdAt: row.created_at,
			startedAt: row.started_at,
			completedAt: row.completed_at,
		});
	} catch (error) {
		return errorResponse(error);
	}
};
