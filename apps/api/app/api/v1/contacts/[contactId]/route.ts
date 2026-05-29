import { listContacts, validateApiKey } from "@repo/database";
import { captureException } from "@repo/observability/error";
import { securePublicApi } from "@repo/security";
import { NextResponse } from "next/server";

const extractBearerToken = (request: Request): string | null => {
	const authHeader = request.headers.get("authorization");
	if (!authHeader?.startsWith("Bearer ")) {
		return null;
	}
	return authHeader.slice(7);
};

interface RouteContext {
	readonly params: Promise<{
		readonly contactId: string;
	}>;
}

/**
 * GET /api/v1/contacts/[contactId]
 * Get a single contact by ID.
 * Requires a valid API key with 'data_read' scope.
 */
export const GET = async (request: Request, context: RouteContext) => {
	try {
		await securePublicApi(request);
	} catch (error) {
		const message =
			error instanceof Error ? error.message : "API access denied";
		return NextResponse.json({ error: message }, { status: 429 });
	}

	try {
		const token = extractBearerToken(request);
		if (!token) {
			return NextResponse.json(
				{ error: "missing_authorization" },
				{ status: 401 },
			);
		}

		const caller = await validateApiKey(token);
		if (!caller || caller.scope !== "data_read") {
			return NextResponse.json(
				{ error: "invalid_or_insufficient_key" },
				{ status: 403 },
			);
		}

		const { contactId } = await context.params;

		// Fetch all contacts and find by ID (getContactById not yet in @repo/database)
		const contacts = await listContacts(200, 0, caller.workspaceId);
		const contact = contacts.find((c) => c.id === contactId);

		if (!contact) {
			return NextResponse.json({ error: "contact_not_found" }, { status: 404 });
		}

		return NextResponse.json({ data: contact });
	} catch (error) {
		captureException(error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "internal_error" },
			{ status: 500 },
		);
	}
};
