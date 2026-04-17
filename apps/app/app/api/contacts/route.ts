import { createContact } from "@repo/database";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requireSettingsAccess } from "@/lib/settings-auth";

const E164_REGEX = /^\+[1-9]\d{1,14}$/;

const createContactSchema = z.object({
	displayName: z.string().min(1).max(200),
	phoneE164: z
		.string()
		.regex(E164_REGEX, "Phone must be in E.164 format (e.g. +15551234567)"),
	tags: z.array(z.string().min(1).max(100)).max(50).optional(),
});

const errorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
	}
	if (
		error instanceof Error &&
		error.message === "contact_phone_duplicate"
	) {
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
	return NextResponse.json(
		{
			error: "contact_request_failed",
			detail: error instanceof Error ? error.message : "unknown",
		},
		{ status: 500 },
	);
};

/**
 * POST /api/contacts
 * Create a new contact in the workspace.
 * workspaceId is resolved from the authenticated session — never from the request body.
 */
export const POST = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const raw = await request.json().catch(() => ({}));
		const payload = createContactSchema.parse(raw);
		const contact = await createContact(workspaceId, {
			displayName: payload.displayName,
			phoneE164: payload.phoneE164,
			tags: payload.tags,
		});
		return NextResponse.json({ contact }, { status: 201 });
	} catch (error) {
		return errorResponse(error);
	}
};
