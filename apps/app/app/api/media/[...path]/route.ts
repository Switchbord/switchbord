import { auth } from "@repo/auth/server";
import { captureException } from "@repo/observability/error";
import {
	buildMediaCachePolicy,
	contentDispositionForKey,
	createPresignedGetUrl,
	isPrivateMediaEnabled,
	isServableMediaBucket,
	keys,
	parseMediaRouteSegments,
	resolveMediaUrlTtlSeconds,
	workspaceIdForStorageKey,
} from "@repo/storage";
import { NextResponse } from "next/server";
import { isWorkspaceMemberCached } from "@/lib/media-membership";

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
 *   `private, max-age=<ttl>` instead of the stored public year-long header,
 *   and non-media types are served as downloads (`attachment`).
 *
 * Served when STORAGE_DRIVER=aws_s3 (flag on or off, so /api/media URLs
 * persisted while the flag was on keep resolving) or when
 * STORAGE_PRIVATE_MEDIA=true. In plain MinIO mode it 404s: presigning there
 * would point browsers at the internal STORAGE_ENDPOINT host.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;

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
		if (env.STORAGE_DRIVER !== "aws_s3" && !isPrivateMediaEnabled()) {
			return notFound();
		}

		const { path } = await context.params;
		const ref = parseMediaRouteSegments(path);
		if (!ref || !isServableMediaBucket(ref.bucket, env)) return notFound();

		const workspaceId = workspaceIdForStorageKey(ref.key);
		if (!workspaceId) return notFound();
		if (!(await isWorkspaceMemberCached(authState.userId, workspaceId))) {
			return notFound();
		}

		const policy = buildMediaCachePolicy(resolveMediaUrlTtlSeconds(env));
		const location = await createPresignedGetUrl(ref.bucket, ref.key, {
			expiresInSeconds: policy.ttlSeconds,
			responseCacheControl: policy.objectCacheControl,
			responseContentDisposition: contentDispositionForKey(ref.key),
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
