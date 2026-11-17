import { deleteContact, updateContact } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withContactDisplayMedia } from "@/lib/contact-display";
import {
	requireContactDeletionAccess,
	requireContactManagementAccess,
} from "@/lib/settings-auth";

const E164_REGEX = /^\+[1-9]\d{1,14}$/;

const updateContactSchema = z.object({
	displayName: z.string().min(1).max(200).optional(),
	phoneE164: z
		.string()
		.regex(E164_REGEX, "Phone must be in E.164 format (e.g. +15551234567)")
		.optional(),
	tags: z.array(z.string().min(1).max(100)).max(50).optional(),
});

const errorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (error instanceof Error && error.message === "contact_not_found") {
		return NextResponse.json({ error: "contact_not_found" }, { status: 404 });
	}
	if (error instanceof Error && error.message === "contact_phone_duplicate") {
		return NextResponse.json(
			{ error: "contact_phone_duplicate" },
			{ status: 409 },
		);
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
			error: "contact_request_failed",
			detail: error instanceof Error ? error.message : "unknown",
		},
		{ status: 500 },
	);
};

/**
 * PATCH /api/contacts/[id]
 * Update a contact. Only provided fields are changed.
 * workspaceId is resolved from the authenticated session — never from the request body.
 */
export const PATCH = async (
	request: Request,
	{ params }: { params: Promise<{ contactId: string }> },
) => {
	try {
		const { workspaceId } = await requireContactManagementAccess();
		const { contactId } = await params;
		const raw = await request.json().catch(() => ({}));
		const payload = updateContactSchema.parse(raw);
		const contact = await updateContact(workspaceId, contactId, payload);
		return NextResponse.json({ contact: withContactDisplayMedia(contact) });
	} catch (error) {
		return errorResponse(error);
	}
};

/**
 * DELETE /api/contacts/[id]
 * Hard-delete a contact from the workspace.
 * workspaceId is resolved from the authenticated session — never from the request body.
 */
export const DELETE = async (
	_request: Request,
	{ params }: { params: Promise<{ contactId: string }> },
) => {
	try {
		const { workspaceId } = await requireContactDeletionAccess();
		const { contactId } = await params;
		await deleteContact(workspaceId, contactId);
		return NextResponse.json({ deleted: true, id: contactId });
	} catch (error) {
		return errorResponse(error);
	}
};
