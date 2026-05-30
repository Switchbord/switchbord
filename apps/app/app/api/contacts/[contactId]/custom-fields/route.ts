import { getContactFields, setContactField } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { requireContactManagementAccess } from "@/lib/settings-auth";

/**
 * GET — get custom field values for a contact
 */
export const GET = async (
	_request: Request,
	{ params }: { params: Promise<{ contactId: string }> },
) => {
	try {
		const { workspaceId } = await requireContactManagementAccess();
		const { contactId } = await params;
		const customFields = await getContactFields(workspaceId, contactId);

		return NextResponse.json({ customFields });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[contact-custom-fields-get] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "contact_custom_fields_get_failed" },
			{ status: 500 },
		);
	}
};

/**
 * PATCH — set a custom field value on a contact
 * Body: { fieldName: string, value: string | number | null }
 */
export const PATCH = async (
	request: Request,
	{ params }: { params: Promise<{ contactId: string }> },
) => {
	try {
		const { workspaceId } = await requireContactManagementAccess();
		const { contactId } = await params;
		const payload = (await request.json()) as {
			fieldName?: string;
			value?: string | number | null;
		};

		if (
			!payload.fieldName ||
			typeof payload.fieldName !== "string" ||
			payload.fieldName.trim().length === 0
		) {
			return NextResponse.json(
				{ error: "field_name_required" },
				{ status: 400 },
			);
		}

		await setContactField(
			workspaceId,
			contactId,
			payload.fieldName.trim(),
			payload.value ?? null,
		);

		return NextResponse.json({ success: true });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[contact-custom-fields-set] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "contact_custom_fields_set_failed" },
			{ status: 500 },
		);
	}
};
