import {
	listConsentHistory,
	recordConsentEvent,
	validateApiKey,
} from "@repo/database";
import { captureException } from "@repo/observability/error";
import { securePublicApi } from "@repo/security";
import { NextResponse } from "next/server";
import { z } from "zod";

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

const postBodySchema = z.object({
	eventType: z.enum(["opted_in", "opted_out"]),
	source: z.literal("api").optional(),
	metadata: z.record(z.string(), z.unknown()).optional(),
});

/**
 * GET /api/v1/contacts/[contactId]/consent
 * Return consent history for a contact.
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

		const history = await listConsentHistory({
			workspaceId: caller.workspaceId,
			contactId,
		});

		return NextResponse.json({ history });
	} catch (error) {
		captureException(error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "internal_error" },
			{ status: 500 },
		);
	}
};

/**
 * POST /api/v1/contacts/[contactId]/consent
 * Record a consent event (opted_in / opted_out) for a contact via API.
 * Requires a valid API key with 'data_write' scope.
 */
export const POST = async (request: Request, context: RouteContext) => {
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
		if (!caller || caller.scope !== "data_write") {
			return NextResponse.json(
				{ error: "invalid_or_insufficient_key" },
				{ status: 403 },
			);
		}

		const { contactId } = await context.params;

		let rawBody: unknown;
		try {
			rawBody = await request.json();
		} catch {
			return NextResponse.json({ error: "invalid_json" }, { status: 400 });
		}

		const parsed = postBodySchema.safeParse(rawBody);
		if (!parsed.success) {
			return NextResponse.json(
				{ error: "invalid_body", details: parsed.error.flatten() },
				{ status: 400 },
			);
		}

		const event = await recordConsentEvent({
			workspaceId: caller.workspaceId,
			contactId,
			eventType: parsed.data.eventType,
			source: "api",
			actor: `apikey:${caller.id ?? "unknown"}`,
			metadata: parsed.data.metadata,
		});

		return NextResponse.json({ data: event }, { status: 201 });
	} catch (error) {
		captureException(error);
		return NextResponse.json(
			{ error: error instanceof Error ? error.message : "internal_error" },
			{ status: 500 },
		);
	}
};
