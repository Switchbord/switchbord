import { auth } from "@repo/auth/server";
import {
	type ContactFieldType,
	createCustomFieldDefinition,
	deleteCustomFieldDefinition,
	listFieldDefinitions,
	updateCustomFieldDefinition,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

const resolveInboxAccess = async () => {
	const authState = await auth();
	if (!authState.userId) {
		throw new Error("unauthenticated");
	}

	const access = await resolveOperatorWorkspaceAccessForRequest({
		userId: authState.userId,
		email: authState.user?.email,
		emailConfirmed: Boolean(authState.user?.email_confirmed_at),
	});

	if (access.status !== "active" || !access.workspace) {
		throw new Error("forbidden");
	}

	return { userId: authState.userId, workspaceId: access.workspace.id };
};

const VALID_FIELD_TYPES: ContactFieldType[] = [
	"text",
	"number",
	"email",
	"url",
	"date",
	"select",
];

/**
 * GET — list all field definitions in the workspace
 */
export const GET = async () => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const fields = await listFieldDefinitions(workspaceId);

		return NextResponse.json({ fields });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[contact-fields-list] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "contact_fields_list_failed" },
			{ status: 500 },
		);
	}
};

/**
 * POST — create a new field definition
 * Body: { name: string, field_type: ContactFieldType, options?: { choices?: string[] }, is_required?: boolean, sort_order?: number }
 */
export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const payload = (await request.json()) as {
			name?: string;
			field_type?: string;
			options?: { choices?: string[] };
			is_required?: boolean;
			sort_order?: number;
		};

		if (
			!payload.name ||
			typeof payload.name !== "string" ||
			payload.name.trim().length === 0
		) {
			return NextResponse.json({ error: "name_required" }, { status: 400 });
		}

		if (payload.name.trim().length > 64) {
			return NextResponse.json({ error: "name_too_long" }, { status: 400 });
		}

		if (
			!payload.field_type ||
			!VALID_FIELD_TYPES.includes(payload.field_type as ContactFieldType)
		) {
			return NextResponse.json(
				{ error: "invalid_field_type" },
				{ status: 400 },
			);
		}

		const fieldType = payload.field_type as ContactFieldType;

		// Validate options for select type
		if (fieldType === "select") {
			const choices = payload.options?.choices;
			if (!choices || !Array.isArray(choices) || choices.length === 0) {
				return NextResponse.json(
					{ error: "select_requires_choices" },
					{ status: 400 },
				);
			}
		}

		const field = await createCustomFieldDefinition(workspaceId, {
			name: payload.name.trim(),
			field_type: fieldType,
			options: payload.options ?? {},
			is_required: payload.is_required ?? false,
			sort_order: payload.sort_order ?? 0,
		});

		return NextResponse.json({ field }, { status: 201 });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		// Handle unique constraint violation
		if (
			error instanceof Error &&
			(error.message.includes("unique") || error.message.includes("duplicate"))
		) {
			return NextResponse.json({ error: "field_name_exists" }, { status: 409 });
		}
		console.error("[contact-fields-create] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "contact_field_create_failed" },
			{ status: 500 },
		);
	}
};

/**
 * PATCH — update a field definition
 * Body: { fieldId: string, name?: string, field_type?: ContactFieldType, options?: { choices?: string[] }, is_required?: boolean, sort_order?: number }
 */
export const PATCH = async (request: Request) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const payload = (await request.json()) as {
			fieldId?: string;
			name?: string;
			field_type?: string;
			options?: { choices?: string[] };
			is_required?: boolean;
			sort_order?: number;
		};

		if (
			!payload.fieldId ||
			typeof payload.fieldId !== "string" ||
			payload.fieldId.trim().length === 0
		) {
			return NextResponse.json({ error: "field_id_required" }, { status: 400 });
		}

		if (
			payload.field_type &&
			!VALID_FIELD_TYPES.includes(payload.field_type as ContactFieldType)
		) {
			return NextResponse.json(
				{ error: "invalid_field_type" },
				{ status: 400 },
			);
		}

		const updates: {
			name?: string;
			field_type?: ContactFieldType;
			options?: { choices?: string[] };
			is_required?: boolean;
			sort_order?: number;
		} = {};

		if (payload.name !== undefined) updates.name = payload.name.trim();
		if (payload.field_type !== undefined)
			updates.field_type = payload.field_type as ContactFieldType;
		if (payload.options !== undefined) updates.options = payload.options;
		if (payload.is_required !== undefined)
			updates.is_required = payload.is_required;
		if (payload.sort_order !== undefined)
			updates.sort_order = payload.sort_order;

		const field = await updateCustomFieldDefinition(
			workspaceId,
			payload.fieldId.trim(),
			updates,
		);

		return NextResponse.json({ field });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		if (
			error instanceof Error &&
			(error.message.includes("unique") || error.message.includes("duplicate"))
		) {
			return NextResponse.json({ error: "field_name_exists" }, { status: 409 });
		}
		console.error("[contact-fields-update] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "contact_field_update_failed" },
			{ status: 500 },
		);
	}
};

/**
 * DELETE — delete a field definition
 * Body: { fieldId: string }
 */
export const DELETE = async (request: Request) => {
	try {
		const { workspaceId } = await resolveInboxAccess();
		const payload = (await request.json()) as { fieldId?: string };

		if (
			!payload.fieldId ||
			typeof payload.fieldId !== "string" ||
			payload.fieldId.trim().length === 0
		) {
			return NextResponse.json({ error: "field_id_required" }, { status: 400 });
		}

		await deleteCustomFieldDefinition(workspaceId, payload.fieldId.trim());

		return NextResponse.json({ success: true });
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
		}
		if (error instanceof Error && error.message === "forbidden") {
			return NextResponse.json({ error: "forbidden" }, { status: 403 });
		}
		console.error("[contact-fields-delete] Error:", error);
		captureException(error);
		return NextResponse.json(
			{ error: "contact_field_delete_failed" },
			{ status: 500 },
		);
	}
};
