// ---------------------------------------------------------------------------
// Media references and UI-facing URLs (BORD-1109)
// ---------------------------------------------------------------------------
//
// Pure helpers (no AWS SDK) so `@repo/database` and app code can map stored
// media references without pulling the S3 client into every import.
//
// A stored media reference is one of:
//   - `messages.media_s3_key`: "<bucket>/<key>"
//   - a storage URL: `${STORAGE_PUBLIC_URL}/<bucket>/<key>`, the MinIO
//     endpoint form, a retired base listed in STORAGE_LEGACY_PUBLIC_URLS, or
//     the canonical S3 URL of the physical bucket
//   - a media route URL: `/api/media/<bucket>/<key>` (relative or absolute)
//
// When STORAGE_PRIVATE_MEDIA=true, UI-facing URLs for storage objects become
// `/api/media/<bucket>/<key>`. That route checks workspace membership and
// 302s to a short-lived presigned GET. With the flag off every helper here
// returns its input unchanged and never parses env.
// ---------------------------------------------------------------------------

import {
	DEFAULT_ASSETS_BUCKET,
	DEFAULT_ATTACHMENTS_BUCKET,
	DEFAULT_LOGOS_BUCKET,
	DEFAULT_MEDIA_BUCKET,
	keys,
	resolveAssetsBucket,
	resolveAttachmentsBucket,
	resolveMediaBucket,
	type StorageDriver,
} from "./keys";

export const MEDIA_ROUTE_PREFIX = "/api/media";

export interface StorageObjectRef {
	readonly bucket: string;
	readonly key: string;
}

type MediaUrlEnv = {
	readonly STORAGE_DRIVER?: StorageDriver | null;
	readonly STORAGE_ENDPOINT?: string | null;
	readonly STORAGE_PUBLIC_URL?: string | null;
	readonly STORAGE_LEGACY_PUBLIC_URLS?: string | null;
	readonly STORAGE_BUCKET?: string | null;
	readonly STORAGE_REGION?: string | null;
	readonly STORAGE_BUCKET_MEDIA?: string | null;
	readonly STORAGE_BUCKET_ASSETS?: string | null;
	readonly STORAGE_BUCKET_ATTACHMENTS?: string | null;
};

const UUID_PATTERN =
	/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Key layouts written by the app (all server-generated):
 *   message-media          {workspaceId}/{YYYY-MM-DD}/{messageId}-{hash}.{ext}
 *   workspace-logos        {workspaceId}/logo.{ext}
 *   workspace-attachments  attachments/{workspaceId}/{conversationId}/{uuid}.{ext}
 *                          contacts/{workspaceId}/{contactId}/avatar-{hash}.jpg
 *   workspace-assets       assets/{workspaceId}/{name}-{sha}-{uuid}.{ext}
 */
const WORKSPACE_SCOPED_KEY_PREFIXES = new Set([
	"attachments",
	"assets",
	"contacts",
]);

const MAX_KEY_LENGTH = 1024;
// biome-ignore lint/suspicious/noControlCharactersInRegex: reject control chars in object keys
const UNSAFE_KEY_CHARS = /[\u0000-\u001f\u007f\\]/;
const BUCKET_NAME_PATTERN = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;

/** Flag check. Reads process.env directly so flag-off callers pay nothing. */
export const isPrivateMediaEnabled = (
	processEnv: Record<string, string | undefined> = process.env,
): boolean => processEnv.STORAGE_PRIVATE_MEDIA?.trim().toLowerCase() === "true";

const isSafeKey = (key: string): boolean =>
	key.length > 0 &&
	key.length <= MAX_KEY_LENGTH &&
	!UNSAFE_KEY_CHARS.test(key) &&
	key
		.split("/")
		.every((segment) => segment !== "" && segment !== "." && segment !== "..");

const toRef = (bucket: string, key: string): StorageObjectRef | null =>
	BUCKET_NAME_PATTERN.test(bucket) && isSafeKey(key) ? { bucket, key } : null;

/** Parse the canonical `"<bucket>/<key>"` string stored in media_s3_key. */
export const parseMediaS3Key = (
	value: string | null | undefined,
): StorageObjectRef | null => {
	const trimmed = value?.trim();
	if (!trimmed) return null;
	const slash = trimmed.indexOf("/");
	if (slash <= 0) return null;
	return toRef(trimmed.slice(0, slash), trimmed.slice(slash + 1));
};

const splitBucketPath = (path: string): StorageObjectRef | null => {
	let decoded: string;
	try {
		decoded = path
			.split("/")
			.map((segment) => decodeURIComponent(segment))
			.join("/");
	} catch {
		return null;
	}
	return parseMediaS3Key(decoded);
};

/** `/api/media/<bucket>/<key>` with each segment URI-encoded. */
export const buildMediaRoutePath = (ref: StorageObjectRef): string =>
	`${MEDIA_ROUTE_PREFIX}/${encodeURIComponent(ref.bucket)}/${ref.key
		.split("/")
		.map((segment) => encodeURIComponent(segment))
		.join("/")}`;

/** Inverse of buildMediaRoutePath for a raw (still-encoded) pathname. */
export const parseMediaRoutePath = (
	pathname: string,
): StorageObjectRef | null => {
	const prefix = `${MEDIA_ROUTE_PREFIX}/`;
	if (!pathname.startsWith(prefix)) return null;
	return splitBucketPath(pathname.slice(prefix.length));
};

/** Next.js catch-all params (`[...path]`) are already decoded. */
export const parseMediaRouteSegments = (
	segments: readonly string[] | undefined,
): StorageObjectRef | null => {
	if (!segments || segments.length < 2) return null;
	const [bucket, ...rest] = segments;
	return bucket ? toRef(bucket, rest.join("/")) : null;
};

/** Logical buckets that /api/media may serve. Contact-import CSVs are excluded. */
export const listServableMediaBuckets = (env?: MediaUrlEnv): string[] => [
	...new Set([
		resolveMediaBucket(env),
		resolveAttachmentsBucket(env),
		resolveAssetsBucket(env),
		DEFAULT_MEDIA_BUCKET,
		DEFAULT_ATTACHMENTS_BUCKET,
		DEFAULT_ASSETS_BUCKET,
		DEFAULT_LOGOS_BUCKET,
	]),
];

export const isServableMediaBucket = (
	bucket: string,
	env?: MediaUrlEnv,
): boolean => listServableMediaBuckets(env).includes(bucket);

/**
 * Workspace that owns an object, from the server-generated key layout.
 * Returns null when the key carries no workspace segment (deny by default).
 */
export const workspaceIdForStorageKey = (key: string): string | null => {
	const [first, second] = key.split("/");
	if (first && UUID_PATTERN.test(first)) return first.toLowerCase();
	if (
		first &&
		WORKSPACE_SCOPED_KEY_PREFIXES.has(first) &&
		second &&
		UUID_PATTERN.test(second)
	) {
		return second.toLowerCase();
	}
	return null;
};

export interface StorageUrlBase {
	readonly origin: string;
	/** Path prefix without trailing slash ("" for host-root bases). */
	readonly path: string;
}

const normaliseBase = (
	raw: string | null | undefined,
): StorageUrlBase | null => {
	const value = raw?.trim();
	if (!value) return null;
	try {
		const url = new URL(value);
		if (url.protocol !== "https:" && url.protocol !== "http:") return null;
		return { origin: url.origin, path: url.pathname.replace(/\/+$/, "") };
	} catch {
		return null;
	}
};

/**
 * Every base URL under which `<bucket>/<key>` paths may have been persisted:
 * current public URL, the MinIO endpoint, retired legacy bases, and the
 * canonical S3 URLs of the physical bucket (virtual-hosted and path-style).
 */
export const listStorageUrlBases = (env: MediaUrlEnv): StorageUrlBase[] => {
	const raw: Array<string | null | undefined> = [env.STORAGE_PUBLIC_URL];
	if (env.STORAGE_DRIVER !== "aws_s3") raw.push(env.STORAGE_ENDPOINT);
	for (const legacy of (env.STORAGE_LEGACY_PUBLIC_URLS ?? "").split(/[\s,]+/)) {
		raw.push(legacy);
	}
	const region = env.STORAGE_REGION?.trim();
	const physical = env.STORAGE_BUCKET?.trim();
	if (region && physical) {
		raw.push(`https://${physical}.s3.${region}.amazonaws.com`);
		raw.push(`https://s3.${region}.amazonaws.com/${physical}`);
	} else if (region && env.STORAGE_DRIVER === "aws_s3") {
		raw.push(`https://s3.${region}.amazonaws.com`);
	}
	return raw
		.map((value) => normaliseBase(value))
		.filter((value): value is StorageUrlBase => value !== null);
};

/**
 * Canonical base for `getPublicUrl` when real S3 runs without
 * STORAGE_PUBLIC_URL: the virtual-hosted URL of the physical bucket. It is a
 * stable identifier (never publicly readable with Block Public Access).
 */
export const canonicalS3PublicBase = (env: MediaUrlEnv): string | null => {
	if (env.STORAGE_DRIVER !== "aws_s3") return null;
	const region = env.STORAGE_REGION?.trim();
	if (!region) return null;
	const physical = env.STORAGE_BUCKET?.trim();
	return physical
		? `https://${physical}.s3.${region}.amazonaws.com`
		: `https://s3.${region}.amazonaws.com`;
};

/**
 * Map any stored media reference to `{ bucket, key }`. Returns null for
 * external URLs (Meta CDN, third-party links) and anything malformed.
 */
export const parseStorageReference = (
	input: string | null | undefined,
	env: MediaUrlEnv = keys(),
): StorageObjectRef | null => {
	const value = input?.trim();
	if (!value) return null;

	if (value.startsWith("/")) {
		const pathname = value.split(/[?#]/, 1)[0] ?? "";
		const routeRef = parseMediaRoutePath(pathname);
		if (routeRef) return routeRef;
		// `getPublicUrl` with no base used to persist "/<bucket>/<key>".
		const bare = splitBucketPath(pathname.slice(1));
		return bare && isServableMediaBucket(bare.bucket, env) ? bare : null;
	}

	let url: URL;
	try {
		url = new URL(value);
	} catch {
		// Not a URL: accept the bare "<bucket>/<key>" form for known buckets.
		const ref = parseMediaS3Key(value);
		return ref && isServableMediaBucket(ref.bucket, env) ? ref : null;
	}

	const routeRef = parseMediaRoutePath(url.pathname);
	if (routeRef) {
		// Route URLs on any origin: only for buckets the route serves.
		return isServableMediaBucket(routeRef.bucket, env) ? routeRef : null;
	}

	for (const base of listStorageUrlBases(env)) {
		if (url.origin !== base.origin) continue;
		const basePath = base.path;
		if (!url.pathname.startsWith(`${basePath}/`)) continue;
		const ref = splitBucketPath(url.pathname.slice(basePath.length + 1));
		if (ref) return ref;
	}
	return null;
};

/**
 * UI-facing URL for a stored media reference (BORD-1109).
 *
 * Flag off: returns `url` unchanged. Flag on: storage objects become
 * `/api/media/<bucket>/<key>` (absolute when `origin` is given); external
 * URLs are returned unchanged. `s3Key` (media_s3_key) wins over the URL.
 */
export const resolveMediaDisplayUrl = <T extends string | null | undefined>(
	url: T,
	options?: {
		readonly s3Key?: string | null;
		readonly origin?: string | null;
		readonly env?: MediaUrlEnv;
		readonly processEnv?: Record<string, string | undefined>;
	},
): T | string => {
	if (!isPrivateMediaEnabled(options?.processEnv)) return url;
	try {
		const env = options?.env ?? keys();
		const fromKey = parseMediaS3Key(options?.s3Key);
		const ref =
			fromKey && isServableMediaBucket(fromKey.bucket, env)
				? fromKey
				: parseStorageReference(url, env);
		if (!ref || !isServableMediaBucket(ref.bucket, env)) return url;
		const path = buildMediaRoutePath(ref);
		return options?.origin ? new URL(path, options.origin).toString() : path;
	} catch {
		// Display mapping must never break a render path.
		return url;
	}
};
