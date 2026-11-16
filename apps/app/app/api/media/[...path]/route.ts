import { auth } from "@repo/auth/server";
import { getWorkspaceRole } from "@repo/database";
import { captureException } from "@repo/observability/error";
import {
	buildMediaCachePolicy,
	createPresignedGetUrl,
	isServableMediaBucket,
	keys,
	parseMediaRouteSegments,
	resolveMediaUrlTtlSeconds,
	workspaceIdForStorageKey,
} from "@repo/storage";
import { NextResponse } from "next/server";

/**
 * GET /api/media/<bucket>/<key...> (BORD-1109)
 *
 * Authenticated media read for the private bucket. Checks that the caller is
 * a member of the workspace that owns the object (from the server-generated
 * key layout), then 302s to a short-lived presigned GET. No bytes pass
 * through the function.
 *
 * - no session: 401
 * - malformed path, non-media bucket, key without a workspace, or caller not
 *   a member of that workspace: 404 (no existence oracle across workspaces)
 * - Cache-Control on the redirect is `private` and shorter than the URL TTL
 *   (STORAGE_MEDIA_URL_TTL_SECONDS, default 600 s); the object response gets
 *   `private, max-age=<ttl>` instead of the stored public year-long header.
 *
 * Always available: STORAGE_PRIVATE_MEDIA only decides whether UI-facing
 * URLs point here, so rows written while the flag was on keep working after
 * a rollback.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

// Positive membership answers only, briefly, so an inbox full of images does
// not cost one DB round trip per image. Removal takes effect within the TTL.
const MEMBERSHIP_CACHE_TTL_MS = 30_000;
const MEMBERSHIP_CACHE_MAX = 1000;
const membershipCache = new Map<string, number>();

const isWorkspaceMember = async (
	userId: string,
	workspaceId: string,
): Promise<boolean> => {
	const cacheKey = `${userId}:${workspaceId}`;
	const now = Date.now();
	const expiresAt = membershipCache.get(cacheKey);
	if (expiresAt && expiresAt > now) return true;
	const role = await getWorkspaceRole(userId, workspaceId);
	if (!role) {
		membershipCache.delete(cacheKey);
		return false;
	}
	if (membershipCache.size >= MEMBERSHIP_CACHE_MAX) membershipCache.clear();
	membershipCache.set(cacheKey, now + MEMBERSHIP_CACHE_TTL_MS);
	return true;
};

/** Test seam. */
export const clearMediaMembershipCacheForTests = () => membershipCache.clear();

const notFound = () =>
	NextResponse.json({ error: "not_found" }, { status: 404, headers: NO_STORE });

interface RouteContext {
	readonly params: Promise<{ readonly path?: string[] }>;
}

export const GET = async (_request: Request, context: RouteContext) => {
	try {
		const authState = await auth();
		if (!authState.userId) {
			return NextResponse.json(
				{ error: "unauthenticated" },
				{ status: 401, headers: NO_STORE },
			);
		}

		const env = keys();
		const { path } = await context.params;
		const ref = parseMediaRouteSegments(path);
		if (!ref || !isServableMediaBucket(ref.bucket, env)) return notFound();

		const workspaceId = workspaceIdForStorageKey(ref.key);
		if (!workspaceId) return notFound();
		if (!(await isWorkspaceMember(authState.userId, workspaceId))) {
			return notFound();
		}

		const policy = buildMediaCachePolicy(resolveMediaUrlTtlSeconds(env));
		const location = await createPresignedGetUrl(ref.bucket, ref.key, {
			expiresInSeconds: policy.ttlSeconds,
			responseCacheControl: policy.objectCacheControl,
			signingWindowSeconds: policy.signingWindowSeconds,
		});

		return new NextResponse(null, {
			status: 302,
			headers: {
				Location: location,
				"Cache-Control": policy.redirectCacheControl,
				Vary: "Cookie",
				"Referrer-Policy": "no-referrer",
			},
		});
	} catch (error) {
		if (error instanceof Error && error.message === "unauthenticated") {
			return NextResponse.json(
				{ error: "unauthenticated" },
				{ status: 401, headers: NO_STORE },
			);
		}
		captureException(error);
		return NextResponse.json(
			{ error: "media_unavailable" },
			{ status: 500, headers: NO_STORE },
		);
	}
};
