// ---------------------------------------------------------------------------
// Media references and UI-facing URLs (BORD-1109)
// ---------------------------------------------------------------------------
//
// Pure helpers (no AWS SDK, no env validation) so `@repo/database` and app
// code can map stored media references without pulling the S3 client into
// every import, and without a zod parse per message row.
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
// 302s to a short-lived presigned GET. With the flag off the display helper
// returns its input unchanged and never reads storage env.
// ---------------------------------------------------------------------------

import {
	DEFAULT_ASSETS_BUCKET,
	DEFAULT_ATTACHMENTS_BUCKET,
	DEFAULT_LOGOS_BUCKET,
	DEFAULT_MEDIA_BUCKET,
	resolveAssetsBucket,
	resolveAttachmentsBucket,
	resolveMediaBucket,
	STORAGE_DRIVERS,
	type StorageDriver,
} from "./keys";

export const MEDIA_ROUTE_PREFIX = "/api/media";

export interface StorageObjectRef {
	readonly bucket: string;
	readonly key: string;
}

export type MediaUrlEnv = {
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

type ProcessEnvLike = Record<string, string | undefined>;

const trimmedOrUndefined = (value: string | undefined) => {
	const trimmed = value?.trim();
	return trimmed ? trimmed : undefined;
};

/**
 * The storage env subset the mapping needs, read straight from process.env
 * (cheap; no zod). Invalid values simply never match.
 */
export const readMediaUrlEnv = (
	processEnv: ProcessEnvLike = process.env,
): MediaUrlEnv => {
	const driver = trimmedOrUndefined(processEnv.STORAGE_DRIVER);
	return {
		STORAGE_DRIVER: (STORAGE_DRIVERS as readonly string[]).includes(
			driver ?? "",
		)
			? (driver as StorageDriver)
			: undefined,
		STORAGE_ENDPOINT: trimmedOrUndefined(processEnv.STORAGE_ENDPOINT),
		STORAGE_PUBLIC_URL: trimmedOrUndefined(processEnv.STORAGE_PUBLIC_URL),
		STORAGE_LEGACY_PUBLIC_URLS: trimmedOrUndefined(
			processEnv.STORAGE_LEGACY_PUBLIC_URLS,
		),
		STORAGE_BUCKET: trimmedOrUndefined(processEnv.STORAGE_BUCKET),
		STORAGE_REGION: trimmedOrUndefined(processEnv.STORAGE_REGION),
		STORAGE_BUCKET_MEDIA: trimmedOrUndefined(processEnv.STORAGE_BUCKET_MEDIA),
		STORAGE_BUCKET_ASSETS: trimmedOrUndefined(processEnv.STORAGE_BUCKET_ASSETS),
		STORAGE_BUCKET_ATTACHMENTS: trimmedOrUndefined(
			processEnv.STORAGE_BUCKET_ATTACHMENTS,
		),
	};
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
	processEnv: ProcessEnvLike = process.env,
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

/** Base for resolving relative URLs; also their origin after parsing. */
const RELATIVE_URL_BASE = "http://relative.invalid";

const originOf = (value: string | null | undefined): string | null => {
	const trimmed = value?.trim();
	if (!trimmed) return null;
	try {
		return new URL(trimmed).origin;
	} catch {
		return null;
	}
};

/**
 * Route reference from an `/api/media/...` URL this app serves: relative, or
 * absolute on the app origin (`appOrigin`, default `NEXT_PUBLIC_APP_URL`).
 * The same path on any other origin is someone else's URL: null.
 */
export const parseMediaRouteUrl = (
	input: string | null | undefined,
	appOrigin: string | null | undefined = process.env.NEXT_PUBLIC_APP_URL,
): StorageObjectRef | null => {
	const value = input?.trim();
	if (!value) return null;
	try {
		const url = new URL(value, RELATIVE_URL_BASE);
		if (
			url.origin !== RELATIVE_URL_BASE &&
			url.origin !== originOf(appOrigin)
		) {
			return null;
		}
		return parseMediaRoutePath(url.pathname);
	} catch {
		return null;
	}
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

/** Extensions served inline from the bucket origin; anything else downloads. */
const INLINE_SAFE_EXTENSIONS = new Set([
	"jpg",
	"jpeg",
	"png",
	"gif",
	"webp",
	"mp4",
	"mov",
	"3gp",
	"webm",
	"ogg",
	"oga",
	"opus",
	"mp3",
	"m4a",
	"aac",
	"amr",
	"wav",
	"pdf",
]);

/**
 * `response-content-disposition` for a presigned GET: undefined (inline) for
 * images, audio, video and PDF; `attachment` for everything else so uploaded
 * HTML/SVG/text never renders on the bucket origin.
 */
export const contentDispositionForKey = (key: string): string | undefined => {
	const lastSegment = key.split("/").pop() ?? "";
	const dot = lastSegment.lastIndexOf(".");
	const ext = dot === -1 ? "" : lastSegment.slice(dot + 1).toLowerCase();
	return INLINE_SAFE_EXTENSIONS.has(ext) ? undefined : "attachment";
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

const withOtherScheme = (base: StorageUrlBase): StorageUrlBase | null => {
	try {
		const url = new URL(base.origin);
		url.protocol = url.protocol === "https:" ? "http:" : "https:";
		return { origin: url.origin, path: base.path };
	} catch {
		return null;
	}
};

/**
 * Every base URL under which `<bucket>/<key>` paths may have been persisted:
 * current public URL, the MinIO endpoint (MinIO mode), retired legacy bases
 * (matched on http and https), and the canonical S3 URLs of the physical
 * bucket (virtual-hosted and path-style).
 */
export const listStorageUrlBases = (env: MediaUrlEnv): StorageUrlBase[] => {
	const bases: StorageUrlBase[] = [];
	const push = (raw: string | null | undefined) => {
		const base = normaliseBase(raw);
		if (base) bases.push(base);
		return base;
	};
	push(env.STORAGE_PUBLIC_URL);
	if (env.STORAGE_DRIVER !== "aws_s3") push(env.STORAGE_ENDPOINT);
	for (const legacy of (env.STORAGE_LEGACY_PUBLIC_URLS ?? "").split(/[\s,]+/)) {
		const base = push(legacy);
		const variant = base ? withOtherScheme(base) : null;
		if (variant) bases.push(variant);
	}
	const region = env.STORAGE_REGION?.trim();
	const physical = env.STORAGE_BUCKET?.trim();
	if (region && physical) {
		push(`https://${physical}.s3.${region}.amazonaws.com`);
		push(`https://s3.${region}.amazonaws.com/${physical}`);
	}
	return bases;
};

/**
 * Canonical base for `getPublicUrl` when real S3 runs without
 * STORAGE_PUBLIC_URL: the virtual-hosted URL of the physical bucket. It is a
 * stable identifier (never publicly readable with Block Public Access).
 */
export const canonicalS3PublicBase = (env: MediaUrlEnv): string | null => {
	if (env.STORAGE_DRIVER !== "aws_s3") return null;
	const region = env.STORAGE_REGION?.trim();
	const physical = env.STORAGE_BUCKET?.trim();
	return region && physical
		? `https://${physical}.s3.${region}.amazonaws.com`
		: null;
};

/**
 * Map any stored media reference to `{ bucket, key }`. Returns null for
 * external URLs (Meta CDN, third-party links) and anything malformed.
 */
export const parseStorageReference = (
	input: string | null | undefined,
	env: MediaUrlEnv = readMediaUrlEnv(),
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
		readonly processEnv?: ProcessEnvLike;
	},
): T | string => {
	if (!isPrivateMediaEnabled(options?.processEnv)) return url;
	try {
		const env = options?.env ?? readMediaUrlEnv(options?.processEnv);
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
