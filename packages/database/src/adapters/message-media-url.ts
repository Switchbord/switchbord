import { resolveMediaDisplayUrl } from "@repo/storage/media-url";

/**
 * BORD-1109: the client-facing URL of a message's media, shared by the HTTP
 * message mapper (mapMessageRow) and the realtime inbound broadcast, so both
 * always carry the same URL.
 *
 * With STORAGE_PRIVATE_MEDIA=true, storage references (media_s3_key,
 * canonical S3, current or retired MinIO URLs) become the authenticated
 * /api/media route; external URLs are unchanged. Flag off it is the identity
 * (env is not even parsed).
 */
export const toClientMediaUrl = <T extends string | null | undefined>(
	url: T,
	s3Key: string | null | undefined,
): T | string => (url || s3Key ? resolveMediaDisplayUrl(url, { s3Key }) : url);
