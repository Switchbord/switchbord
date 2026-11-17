import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

/**
 * Object-storage topology (BORD-999, BORD-1109).
 *
 * One code path (`@repo/storage`) serves every install. Re-point at deploy
 * time via env — no product code forks:
 *
 * - Railway + MinIO: STORAGE_DRIVER=s3_compatible + STORAGE_ENDPOINT=http(s)://minio:9000
 * - R2 / Supabase S3 / other S3 APIs: STORAGE_DRIVER=s3_compatible + endpoint/public URL
 * - Real AWS S3 (BORD-1109): STORAGE_DRIVER=aws_s3 + STORAGE_REGION + STORAGE_BUCKET.
 *   No endpoint (the SDK resolves the regional endpoint), virtual-hosted
 *   addressing. Credentials, highest first (see credentials.ts):
 *   STORAGE_AWS_ROLE_ARN on Vercel (OIDC role session, no static keys) >
 *   STORAGE_ACCESS_KEY + STORAGE_SECRET_KEY > the SDK default provider chain
 *   (ECS task role, env credentials, web identity).
 * - Vercel Blob: STORAGE_DRIVER=vercel_blob + BLOB_READ_WRITE_TOKEN (adapter TBD;
 *   driver is recognised so installs can declare intent without a silent fallback)
 *
 * Bucket names stay logical (`message-media`, `workspace-assets`, …) so apps
 * never hard-code a vendor path layout. When STORAGE_BUCKET is set, every
 * logical bucket becomes a key prefix inside that one physical bucket:
 * `s3://$STORAGE_BUCKET/<logical-bucket>/<key>`. That is the string the DB
 * stores in `messages.media_s3_key` and the path the old MinIO public URLs
 * carried, so objects copied from MinIO keep their keys.
 */
export const STORAGE_DRIVERS = [
	"s3_compatible",
	"vercel_blob",
	"aws_s3",
] as const;

export type StorageDriver = (typeof STORAGE_DRIVERS)[number];

export const DEFAULT_MEDIA_BUCKET = "message-media";
export const DEFAULT_ASSETS_BUCKET = "workspace-assets";
export const DEFAULT_ATTACHMENTS_BUCKET = "workspace-attachments";
/** Workspace logos (apps/app settings/workspace/logo route). */
export const DEFAULT_LOGOS_BUCKET = "workspace-logos";

/** Region for S3-compatible hosts that ignore it (MinIO). Unchanged default. */
export const DEFAULT_S3_COMPATIBLE_REGION = "eu-central-1";
/** Browser-facing presigned GET lifetime (media route redirect). */
export const DEFAULT_MEDIA_URL_TTL_SECONDS = 600;
/** Provider-facing presigned GET lifetime (Meta fetches at send time). */
export const DEFAULT_PROVIDER_URL_TTL_SECONDS = 3600;
/** getSignedUrl() default lifetime. */
export const DEFAULT_SIGNED_URL_TTL_SECONDS = 3600;
/** createPresignedUpload() default lifetime (browser PUT). */
export const DEFAULT_UPLOAD_URL_TTL_SECONDS = 300;
const MIN_PRESIGN_TTL_SECONDS = 60;
/** SigV4 presigned URLs cannot outlive 7 days. */
const MAX_PRESIGN_TTL_SECONDS = 604_800;

const optionalTrimmed = (value: string | undefined) => {
	const trimmed = value?.trim();
	return trimmed ? trimmed : undefined;
};

export const keys = () =>
	createEnv({
		server: {
			/**
			 * Declarative driver. Defaults to s3_compatible so existing MinIO /
			 * Supabase S3 / R2 installs keep working without a new env var.
			 */
			STORAGE_DRIVER: z
				.enum(STORAGE_DRIVERS)
				.optional()
				.default("s3_compatible"),
			/** S3-compatible endpoint (MinIO). Ignored when STORAGE_DRIVER=aws_s3. */
			STORAGE_ENDPOINT: z.string().url().optional(),
			STORAGE_ACCESS_KEY: z.string().optional(),
			STORAGE_SECRET_KEY: z.string().optional(),
			/**
			 * aws_s3 on Vercel only: IAM role assumed with the deployment's
			 * Vercel OIDC token (BORD-1109). Beats static keys. Ignored outside
			 * Vercel (VERCEL!=1) and for other drivers. Validated when used.
			 */
			STORAGE_AWS_ROLE_ARN: z.string().optional(),
			/**
			 * Role session length in seconds (default 7200, 900..43200). Must be at
			 * least the longest presign TTL + 900 and at most the role's
			 * max_session_duration.
			 */
			STORAGE_AWS_ROLE_SESSION_SECONDS: z.string().optional(),
			/**
			 * Required for aws_s3. s3_compatible falls back to eu-central-1
			 * (MinIO ignores it). See resolveStorageRegion().
			 */
			STORAGE_REGION: z.string().optional(),
			STORAGE_PUBLIC_URL: z.string().url().optional(),
			/**
			 * Path-style addressing is required for MinIO and Supabase S3.
			 * Unset = path-style for s3_compatible, virtual-hosted for aws_s3.
			 */
			STORAGE_FORCE_PATH_STYLE: z.enum(["true", "false"]).optional(),
			/**
			 * Single physical bucket (BORD-1109). When set, logical buckets are
			 * key prefixes inside it. Unset = logical bucket names are physical
			 * bucket names (MinIO layout).
			 */
			STORAGE_BUCKET: z.string().min(1).optional(),
			/**
			 * BORD-1109 flag. "true" = UI-facing media URLs point at the
			 * authenticated /api/media route (private bucket). Anything else =
			 * current public-URL behaviour.
			 */
			STORAGE_PRIVATE_MEDIA: z.string().optional(),
			/** Browser presigned GET TTL in seconds (default 600, 60..604800). */
			STORAGE_MEDIA_URL_TTL_SECONDS: z.string().optional(),
			/** Provider (Meta) presigned GET TTL in seconds (default 3600). */
			STORAGE_PROVIDER_URL_TTL_SECONDS: z.string().optional(),
			/**
			 * Comma-separated public base URLs of retired stores (e.g. the old
			 * Railway MinIO STORAGE_PUBLIC_URL). Stored URLs under these bases
			 * map back to `<bucket>/<key>` and are served by /api/media.
			 */
			STORAGE_LEGACY_PUBLIC_URLS: z.string().optional(),
			/** Logical bucket used for message / template-header media binaries. */
			STORAGE_BUCKET_MEDIA: z.string().min(1).optional(),
			/** Logical bucket used for workspace asset library (logos, header pickers). */
			STORAGE_BUCKET_ASSETS: z.string().min(1).optional(),
			/** Logical bucket used for attachments / fallback media. */
			STORAGE_BUCKET_ATTACHMENTS: z.string().min(1).optional(),
			/** Vercel Blob token — only consumed when STORAGE_DRIVER=vercel_blob. */
			BLOB_READ_WRITE_TOKEN: z.string().optional(),
		},
		runtimeEnv: {
			STORAGE_DRIVER: process.env.STORAGE_DRIVER?.trim() || undefined,
			// Empty strings (blank dashboard values) count as unset instead of
			// failing URL validation for every storage call.
			STORAGE_ENDPOINT: optionalTrimmed(process.env.STORAGE_ENDPOINT),
			STORAGE_ACCESS_KEY: process.env.STORAGE_ACCESS_KEY?.trim(),
			STORAGE_SECRET_KEY: process.env.STORAGE_SECRET_KEY?.trim(),
			STORAGE_AWS_ROLE_ARN: optionalTrimmed(process.env.STORAGE_AWS_ROLE_ARN),
			STORAGE_AWS_ROLE_SESSION_SECONDS: optionalTrimmed(
				process.env.STORAGE_AWS_ROLE_SESSION_SECONDS,
			),
			STORAGE_REGION: optionalTrimmed(process.env.STORAGE_REGION),
			STORAGE_PUBLIC_URL: optionalTrimmed(process.env.STORAGE_PUBLIC_URL),
			STORAGE_FORCE_PATH_STYLE: optionalTrimmed(
				process.env.STORAGE_FORCE_PATH_STYLE,
			) as "true" | "false" | undefined,
			STORAGE_BUCKET: optionalTrimmed(process.env.STORAGE_BUCKET),
			STORAGE_PRIVATE_MEDIA: optionalTrimmed(process.env.STORAGE_PRIVATE_MEDIA),
			STORAGE_MEDIA_URL_TTL_SECONDS: optionalTrimmed(
				process.env.STORAGE_MEDIA_URL_TTL_SECONDS,
			),
			STORAGE_PROVIDER_URL_TTL_SECONDS: optionalTrimmed(
				process.env.STORAGE_PROVIDER_URL_TTL_SECONDS,
			),
			STORAGE_LEGACY_PUBLIC_URLS: optionalTrimmed(
				process.env.STORAGE_LEGACY_PUBLIC_URLS,
			),
			STORAGE_BUCKET_MEDIA: process.env.STORAGE_BUCKET_MEDIA?.trim(),
			STORAGE_BUCKET_ASSETS: process.env.STORAGE_BUCKET_ASSETS?.trim(),
			STORAGE_BUCKET_ATTACHMENTS:
				process.env.STORAGE_BUCKET_ATTACHMENTS?.trim(),
			BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN?.trim(),
		},
	});

export type StorageEnv = ReturnType<typeof keys>;

export const resolveMediaBucket = (env?: {
	readonly STORAGE_BUCKET_MEDIA?: string | null;
}): string => env?.STORAGE_BUCKET_MEDIA?.trim() || DEFAULT_MEDIA_BUCKET;

export const resolveAssetsBucket = (env?: {
	readonly STORAGE_BUCKET_ASSETS?: string | null;
}): string => env?.STORAGE_BUCKET_ASSETS?.trim() || DEFAULT_ASSETS_BUCKET;

export const resolveAttachmentsBucket = (env?: {
	readonly STORAGE_BUCKET_ATTACHMENTS?: string | null;
}): string =>
	env?.STORAGE_BUCKET_ATTACHMENTS?.trim() || DEFAULT_ATTACHMENTS_BUCKET;

export const resolveForcePathStyle = (env?: {
	readonly STORAGE_DRIVER?: StorageDriver | null;
	readonly STORAGE_FORCE_PATH_STYLE?: "true" | "false" | null;
}): boolean => {
	if (env?.STORAGE_FORCE_PATH_STYLE === "false") return false;
	if (env?.STORAGE_FORCE_PATH_STYLE === "true") return true;
	// AWS virtual-hosted defaults to false; everything else path-style.
	return env?.STORAGE_DRIVER !== "aws_s3";
};

/**
 * aws_s3 needs an explicit STORAGE_REGION. There is deliberately no
 * AWS_REGION fallback: on Vercel that is the function region (fra1 =
 * eu-central-1), not the bucket region, and a wrong region signs unusable URLs.
 */
export const resolveStorageRegion = (env?: {
	readonly STORAGE_DRIVER?: StorageDriver | null;
	readonly STORAGE_REGION?: string | null;
}): string => {
	const region = env?.STORAGE_REGION?.trim();
	if (region) return region;
	if (env?.STORAGE_DRIVER === "aws_s3") {
		throw new Error(
			"STORAGE_REGION is required when STORAGE_DRIVER=aws_s3 (e.g. eu-south-1).",
		);
	}
	return DEFAULT_S3_COMPATIBLE_REGION;
};

/**
 * Map a logical `(bucket, key)` to the physical S3 location. With
 * STORAGE_BUCKET unset this is the identity (MinIO: one bucket per logical
 * name); with it set the logical bucket becomes the first key segment.
 *
 * aws_s3 requires STORAGE_BUCKET: S3 bucket names are global, so logical
 * names like `message-media` must never be sent to S3 as physical buckets.
 */
export const resolveObjectLocation = (
	env:
		| {
				readonly STORAGE_DRIVER?: StorageDriver | null;
				readonly STORAGE_BUCKET?: string | null;
		  }
		| undefined,
	bucket: string,
	key: string,
): { readonly Bucket: string; readonly Key: string } => {
	const physical = env?.STORAGE_BUCKET?.trim();
	if (!physical) {
		if (env?.STORAGE_DRIVER === "aws_s3") {
			throw new Error(
				"STORAGE_BUCKET is required when STORAGE_DRIVER=aws_s3 (the physical bucket name).",
			);
		}
		return { Bucket: bucket, Key: key };
	}
	return { Bucket: physical, Key: `${bucket}/${key}` };
};

const clampTtl = (raw: string | null | undefined, fallback: number): number => {
	const value = raw?.trim();
	if (!value || !/^\d+$/.test(value)) return fallback;
	const parsed = Number.parseInt(value, 10);
	return Math.min(
		Math.max(parsed, MIN_PRESIGN_TTL_SECONDS),
		MAX_PRESIGN_TTL_SECONDS,
	);
};

export const resolveMediaUrlTtlSeconds = (env?: {
	readonly STORAGE_MEDIA_URL_TTL_SECONDS?: string | null;
}): number =>
	clampTtl(env?.STORAGE_MEDIA_URL_TTL_SECONDS, DEFAULT_MEDIA_URL_TTL_SECONDS);

export const resolveProviderUrlTtlSeconds = (env?: {
	readonly STORAGE_PROVIDER_URL_TTL_SECONDS?: string | null;
}): number =>
	clampTtl(
		env?.STORAGE_PROVIDER_URL_TTL_SECONDS,
		DEFAULT_PROVIDER_URL_TTL_SECONDS,
	);

/**
 * Cache policy for the authenticated media redirect (BORD-1109).
 *
 * - The 302 is `private` and lives a quarter of the TTL, so a cached redirect
 *   always points at a URL with at least half its lifetime left.
 * - The signing date is quantised to the same window, so repeat requests in a
 *   window get the same URL and the browser can reuse the cached object.
 * - The object response overrides the stored `public, max-age=31536000`
 *   (MinIO-era uploads) with `private, max-age=<ttl>`.
 */
export const buildMediaCachePolicy = (ttlSeconds: number) => {
	const windowSeconds = Math.max(1, Math.floor(ttlSeconds / 4));
	return {
		ttlSeconds,
		signingWindowSeconds: windowSeconds,
		redirectCacheControl: `private, max-age=${windowSeconds}`,
		objectCacheControl: `private, max-age=${ttlSeconds}`,
	} as const;
};
