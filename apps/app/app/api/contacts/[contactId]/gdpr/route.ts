import { eraseContactData, exportContactData } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireCustomerDataAccess } from "@/lib/settings-auth";

/**
 * GET /api/contacts/[contactId]/gdpr
 * GDPR Article 15/20: Export all personal data for a contact as a JSON download.
 */
export const GET = async (
	_request: Request,
	{ params }: { params: Promise<{ contactId: string }> },
) => {
	try {
		const { userId: _userId } = await requireCustomerDataAccess();
		const { contactId } = await params;

		const url = new URL(_request.url);
		const workspaceId = url.searchParams.get("workspaceId");
		if (!workspaceId) {
			return NextResponse.json(
				{ error: "workspaceId query parameter is required" },
				{ status: 400 },
			);
		}

		const exportData = await exportContactData(contactId, workspaceId);

		return new NextResponse(JSON.stringify(exportData, null, 2), {
			status: 200,
			headers: {
				"Content-Type": "application/json",
				"Content-Disposition": `attachment; filename="gdpr-export-${contactId}.json"`,
			},
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		if (error instanceof Error && error.message === "contact_not_found") {
			return NextResponse.json({ error: "contact_not_found" }, { status: 404 });
		}

		captureException(error);
		return NextResponse.json(
			{
				error: error instanceof Error ? error.message : "gdpr_export_failed",
			},
			{ status: 500 },
		);
	}
};

/**
 * DELETE /api/contacts/[contactId]/gdpr
 * GDPR Article 17: Right to Erasure — anonymize and soft-delete a contact.
 */
export const DELETE = async (
	_request: Request,
	{ params }: { params: Promise<{ contactId: string }> },
) => {
	try {
		const { userId } = await requireCustomerDataAccess();
		const { contactId } = await params;

		const url = new URL(_request.url);
		const workspaceId = url.searchParams.get("workspaceId");
		if (!workspaceId) {
			return NextResponse.json(
				{ error: "workspaceId query parameter is required" },
				{ status: 400 },
			);
		}

		await eraseContactData(contactId, workspaceId, userId);

		return NextResponse.json({ erased: true, contactId });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}

		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}

		if (error instanceof Error && error.message === "contact_not_found") {
			return NextResponse.json({ error: "contact_not_found" }, { status: 404 });
		}

		captureException(error);
		return NextResponse.json(
			{
				error: error instanceof Error ? error.message : "gdpr_erasure_failed",
			},
			{ status: 500 },
		);
	}
};
