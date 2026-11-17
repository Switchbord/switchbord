import { auth } from "@repo/auth/server";
import { NextResponse } from "next/server";
import { resolveOperatorWorkspaceAccessForRequest } from "@/lib/operator-access";

/**
 * Shared request helpers for the conversation notes routes
 * (`notes/route.ts` for list/create, `notes/[noteId]/route.ts` for
 * edit/delete).
 */

export const resolveInboxAccess = async () => {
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

export const validateId = (id: string) => {
	const normalized = id.trim();
	if (!normalized || normalized.length > 128) {
		throw new Error("invalid_id");
	}
	return normalized;
};

// Note and conversation ids are uuid columns. Postgres rejects any other value
// with 22P02, which the adapters surface as a 500, so check the shape first.
const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isUuid = (value: string): boolean => UUID_PATTERN.test(value);

export const validateBody = (body: unknown): string => {
	if (typeof body !== "string" || body.trim().length === 0) {
		throw new Error("invalid_body");
	}
	if (body.length > 10000) {
		throw new Error("body_too_long");
	}
	return body.trim();
};

const CLIENT_ERRORS: Readonly<Record<string, number>> = {
	unauthenticated: 401,
	forbidden: 403,
	invalid_id: 400,
	invalid_body: 400,
	body_too_long: 400,
};

/**
 * Maps the helpers' error codes to JSON responses. Returns `null` for any
 * other error so the caller reports it as a 500.
 */
export const noteClientErrorResponse = (error: unknown) => {
	if (!(error instanceof Error)) {
		return null;
	}
	const status = CLIENT_ERRORS[error.message];
	return status
		? NextResponse.json({ error: error.message }, { status })
		: null;
};
