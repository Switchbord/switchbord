import { createEnv } from "@t3-oss/env-nextjs";
import { z } from "zod";

/**
 * Object-storage topology (BORD-999).
 *
 * One code path (`@repo/storage`) serves every install. Re-point at deploy
 * time via env — no product code forks:
 *
 * - Railway + MinIO: STORAGE_DRIVER=s3_compatible + STORAGE_ENDPOINT=http(s)://minio:9000
 * - AWS S3 / R2 / Supabase S3: STORAGE_DRIVER=s3_compatible + endpoint/public URL
 * - Vercel Blob: STORAGE_DRIVER=vercel_blob + BLOB_READ_WRITE_TOKEN (adapter TBD;
 *   driver is recognised so installs can declare intent without a silent fallback)
 *
 * Bucket names stay logical (`message-media`, `workspace-assets`, …) so apps
 * never hard-code a vendor path layout.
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
			STORAGE_ENDPOINT: z.string().url().optional(),
			STORAGE_ACCESS_KEY: z.string().optional(),
			STORAGE_SECRET_KEY: z.string().optional(),
			STORAGE_REGION: z.string().optional().default("eu-central-1"),
			STORAGE_PUBLIC_URL: z.string().url().optional(),
			/**
			 * Path-style addressing is required for MinIO and Supabase S3.
			 * Real AWS virtual-hosted can set this to "false".
			 */
			STORAGE_FORCE_PATH_STYLE: z
				.enum(["true", "false"])
				.optional()
				.default("true"),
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
			STORAGE_ENDPOINT: process.env.STORAGE_ENDPOINT?.trim(),
			STORAGE_ACCESS_KEY: process.env.STORAGE_ACCESS_KEY?.trim(),
			STORAGE_SECRET_KEY: process.env.STORAGE_SECRET_KEY?.trim(),
			STORAGE_REGION: process.env.STORAGE_REGION?.trim(),
			STORAGE_PUBLIC_URL: process.env.STORAGE_PUBLIC_URL?.trim(),
			STORAGE_FORCE_PATH_STYLE: process.env.STORAGE_FORCE_PATH_STYLE?.trim() as
				| "true"
				| "false"
				| undefined,
			STORAGE_BUCKET_MEDIA: process.env.STORAGE_BUCKET_MEDIA?.trim(),
			STORAGE_BUCKET_ASSETS: process.env.STORAGE_BUCKET_ASSETS?.trim(),
			STORAGE_BUCKET_ATTACHMENTS:
				process.env.STORAGE_BUCKET_ATTACHMENTS?.trim(),
			BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN?.trim(),
		},
	});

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
