import {
	handleIdentityRequest,
	isIdentityEndpointEnabled,
	readIdentityBody,
} from "@repo/auth/identity";
import { createAdminClient, createAuthIdentityStore } from "@repo/database";

/**
 * BORD-1112 (AUTH wave 3, ADR §3.7, PR D): the server path the Cognito triggers call
 * (migrate / lookup / signup-check / provision). HMAC-authenticated, no user session.
 * Thin wrapper: the logic lives in @repo/auth/identity, the service-role store in
 * @repo/database. 404 unless AUTH_BACKEND=cognito and COGNITO_IDENTITY_HMAC_SECRET is set,
 * before the body is read.
 */
export const dynamic = "force-dynamic";

const respond = (
	status: number,
	body: Readonly<Record<string, unknown>> | null,
): Response =>
	body === null
		? new Response(null, { status, headers: { "cache-control": "no-store" } })
		: Response.json(body, { status, headers: { "cache-control": "no-store" } });

export const POST = async (request: Request): Promise<Response> => {
	if (!isIdentityEndpointEnabled(process.env)) return respond(404, null);

	const body = await readIdentityBody(request);
	if (!body.ok) {
		return respond(body.status, { ok: false, error: "payload_too_large" });
	}

	const result = await handleIdentityRequest({
		rawBody: body.rawBody,
		headers: request.headers,
		now: Date.now(),
		env: process.env,
		store: createAuthIdentityStore(createAdminClient()),
	});
	return respond(result.status, result.body);
};
