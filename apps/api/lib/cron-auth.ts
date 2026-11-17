import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Shared auth for the /api/internal/cron/* route handlers (BORD-1105).
 *
 * Vercel Cron calls each `crons[].path` in apps/api/vercel.json with GET and,
 * when the project defines CRON_SECRET, `Authorization: Bearer <CRON_SECRET>`.
 * The middleware lets that bearer through for the cron prefix only; the
 * handler checks it again here.
 *
 * - CRON_SECRET unset in production: 503 (never run unauthenticated).
 * - CRON_SECRET set: the bearer must match it, else 401.
 * - CRON_SECRET unset outside production: allowed (local runs).
 */

const digest = (value: string) => createHash("sha256").update(value).digest();

const bearerToken = (request: Request): string | undefined => {
	const header = request.headers.get("authorization");
	return header?.startsWith("Bearer ")
		? header.slice("Bearer ".length)
		: undefined;
};

const matchesSecret = (provided: string | undefined, secret: string) =>
	provided !== undefined && timingSafeEqual(digest(provided), digest(secret));

/**
 * Returns the error response for a request that is not an authorised cron
 * call, or `null` when the handler may run.
 */
export const rejectUnauthorizedCronRequest = (
	request: Request,
): Response | null => {
	const cronSecret = process.env.CRON_SECRET;
	if (!cronSecret) {
		return process.env.NODE_ENV === "production"
			? Response.json(
					{ success: false, error: "cron_secret_missing" },
					{ status: 503 },
				)
			: null;
	}
	if (!matchesSecret(bearerToken(request), cronSecret)) {
		return Response.json(
			{ success: false, error: "unauthorized" },
			{ status: 401 },
		);
	}
	return null;
};
