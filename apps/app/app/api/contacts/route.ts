import { createContact, listContactsFiltered } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withContactDisplayMedia } from "@/lib/contact-display";
import { requireSettingsAccess } from "@/lib/settings-auth";

const E164_REGEX = /^\+[1-9]\d{1,14}$/;

const createContactSchema = z.object({
	displayName: z.string().min(1).max(200),
	phoneE164: z
		.string()
		.regex(E164_REGEX, "Phone must be in E.164 format (e.g. +155****4567)"),
	tags: z.array(z.string().min(1).max(100)).max(50).optional(),
});

const errorResponse = (error: unknown) => {
	if (error instanceof Error && error.message === "unauthenticated") {
		return NextResponse.json({ error: "unauthenticated" }, { status: 401 });
	}
	if (error instanceof Error && error.message === "forbidden") {
		return NextResponse.json({ error: "forbidden" }, { status: 403 });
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
 * GET /api/contacts
 * List contacts with optional tag + search filters.
 */
export const GET = async (request: Request) => {
	try {
		const { workspaceId } = await requireSettingsAccess();
		const url = new URL(request.url);
		const tagFilter = url.searchParams.getAll("tag");
		const search = url.searchParams.get("search") ?? undefined;
		const limit = Math.min(
			parseInt(url.searchParams.get("limit") ?? "50", 10) || 50,
			200,
		);
		const offset = parseInt(url.searchParams.get("offset") ?? "0", 10) || 0;
		const { contacts, totalCount } = await listContactsFiltered({
			workspaceId,
			tagFilter: tagFilter.length > 0 ? tagFilter : undefined,
			search,
			limit,
			offset,
		});
		return NextResponse.json({
			contacts: contacts.map((contact) => withContactDisplayMedia(contact)),
			totalCount,
		});
	} catch (error) {
		return errorResponse(error);
	}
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
		return NextResponse.json(
			{ contact: withContactDisplayMedia(contact) },
			{ status: 201 },
		);
	} catch (error) {
		return errorResponse(error);
	}
};
