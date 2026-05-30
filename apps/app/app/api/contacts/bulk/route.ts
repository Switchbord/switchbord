import {
	bulkAddToSegment,
	bulkDeleteContacts,
	bulkExportContacts,
	bulkTagContacts,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
	requireContactBulkDestructiveAccess,
	requireContactManagementAccess,
} from "@/lib/settings-auth";

const bulkActionSchema = z.object({
	action: z.enum(["tag", "segment", "delete", "export"]),
	contactIds: z.array(z.string().uuid()).min(1).optional(),
	tagIds: z.array(z.string().uuid()).min(1).optional(),
	tagAction: z.enum(["add", "remove"]).optional(),
	segmentId: z.string().uuid().optional(),
});

const errorResponse = (error: unknown) => {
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
			error: "bulk_request_failed",
			detail: error instanceof Error ? error.message : "unknown",
		},
		{ status: 500 },
	);
};

/**
 * POST /api/contacts/bulk
 * Perform bulk operations on contacts: tag, segment, delete, export.
 * workspaceId is resolved from the authenticated session — never from the request body.
 */
export const POST = async (request: Request) => {
	try {
		const raw = await request.json().catch(() => ({}));
		const payload = bulkActionSchema.parse(raw);
		const { workspaceId } = ["delete", "export"].includes(payload.action)
			? await requireContactBulkDestructiveAccess()
			: await requireContactManagementAccess();

		switch (payload.action) {
			case "tag": {
				if (!payload.tagIds || payload.tagIds.length === 0) {
					return NextResponse.json(
						{
							error: "validation_error",
							detail: "tagIds required for tag action",
						},
						{ status: 400 },
					);
				}
				if (!payload.contactIds || payload.contactIds.length === 0) {
					return NextResponse.json(
						{
							error: "validation_error",
							detail: "contactIds required for tag action",
						},
						{ status: 400 },
					);
				}
				const tagAction = payload.tagAction ?? "add";
				const result = await bulkTagContacts(
					workspaceId,
					payload.contactIds,
					payload.tagIds,
					tagAction,
				);
				return NextResponse.json({
					action: "tag",
					tagAction,
					contactsAffected: result.contactsAffected,
				});
			}

			case "segment": {
				if (!payload.segmentId) {
					return NextResponse.json(
						{
							error: "validation_error",
							detail: "segmentId required for segment action",
						},
						{ status: 400 },
					);
				}
				if (!payload.contactIds || payload.contactIds.length === 0) {
					return NextResponse.json(
						{
							error: "validation_error",
							detail: "contactIds required for segment action",
						},
						{ status: 400 },
					);
				}
				const result = await bulkAddToSegment(
					workspaceId,
					payload.contactIds,
					payload.segmentId,
				);
				return NextResponse.json({
					action: "segment",
					contactsAdded: result.contactsAdded,
				});
			}

			case "delete": {
				if (!payload.contactIds || payload.contactIds.length === 0) {
					return NextResponse.json(
						{
							error: "validation_error",
							detail: "contactIds required for delete action",
						},
						{ status: 400 },
					);
				}
				const result = await bulkDeleteContacts(
					workspaceId,
					payload.contactIds,
				);
				return NextResponse.json({
					action: "delete",
					contactsDeleted: result.contactsDeleted,
				});
			}

			case "export": {
				const csv = await bulkExportContacts(workspaceId, payload.contactIds);
				return new Response(csv, {
					status: 200,
					headers: {
						"Content-Type": "text/csv",
						"Content-Disposition": `attachment; filename="contacts-export-${new Date().toISOString().slice(0, 10)}.csv"`,
					},
				});
			}

			default:
				return NextResponse.json(
					{ error: "validation_error", detail: "Unknown action" },
					{ status: 400 },
				);
		}
	} catch (error) {
		return errorResponse(error);
	}
};
