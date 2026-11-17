import {
	DeleteObjectCommand,
	GetObjectCommand,
	ListObjectsV2Command,
	PutObjectCommand,
	S3Client,
	type S3ClientConfig,
} from "@aws-sdk/client-s3";
import { getSignedUrl as awsGetSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
	assertPresignTtlCoveredBySession,
	currentStorageRuntime,
	describeVercelOidcSettings,
	getVercelOidcCredentialProvider,
	resetStorageCredentialsForTests,
	resolveStorageCredentialSource,
	resolveVercelOidcSettings,
	type StorageRuntime,
} from "./credentials";
import {
	DEFAULT_SIGNED_URL_TTL_SECONDS,
	DEFAULT_UPLOAD_URL_TTL_SECONDS,
	keys,
	resolveForcePathStyle,
	resolveObjectLocation,
	resolveProviderUrlTtlSeconds,
	resolveStorageRegion,
	type StorageDriver,
	type StorageEnv,
} from "./keys";
import {
	canonicalS3PublicBase,
	isPrivateMediaEnabled,
	isServableMediaBucket,
	parseMediaRoutePath,
	parseMediaRouteUrl,
	parseMediaS3Key,
	parseStorageReference,
	type StorageObjectRef,
	workspaceIdForStorageKey,
} from "./media-url";

type ClientPurpose = "default" | "presign-upload";

const _clients = new Map<
	ClientPurpose,
	{ readonly signature: string; readonly client: S3Client }
>();

function assertS3CompatibleDriver(driver: StorageDriver): void {
	if (driver === "vercel_blob") {
		throw new Error(
			"STORAGE_DRIVER=vercel_blob is reserved but not yet wired. Use STORAGE_DRIVER=s3_compatible (MinIO / S3 / R2) for durable media until the Blob adapter ships.",
		);
	}
}

type ClientEnv = Pick<
	StorageEnv,
	| "STORAGE_DRIVER"
	| "STORAGE_ENDPOINT"
	| "STORAGE_ACCESS_KEY"
	| "STORAGE_SECRET_KEY"
	| "STORAGE_REGION"
	| "STORAGE_FORCE_PATH_STYLE"
> &
	Partial<
		Pick<
			StorageEnv,
			| "STORAGE_AWS_ROLE_ARN"
			| "STORAGE_AWS_ROLE_SESSION_SECONDS"
			| "STORAGE_MEDIA_URL_TTL_SECONDS"
			| "STORAGE_PROVIDER_URL_TTL_SECONDS"
		>
	>;

/**
 * S3 client config for the selected driver (BORD-1109).
 *
 * - s3_compatible (MinIO): env endpoint, path-style, static keys. Unchanged.
 * - aws_s3: no endpoint (SDK regional endpoint), always virtual-hosted (the
 *   CSP frame-src and canonical URLs assume it; a leftover
 *   STORAGE_FORCE_PATH_STYLE is ignored), STORAGE_REGION required.
 * - Credentials (credentials.ts), highest first: the Vercel OIDC role session
 *   (aws_s3 + STORAGE_AWS_ROLE_ARN on Vercel), static keys, else unset so the
 *   default provider chain applies (ECS task role on the worker, unchanged).
 *   The OIDC provider is one per process, shared by both clients.
 */
export const buildS3ClientConfig = (
	env: ClientEnv,
	runtime: StorageRuntime = currentStorageRuntime(),
): S3ClientConfig => {
	const driver = env.STORAGE_DRIVER ?? "s3_compatible";
	assertS3CompatibleDriver(driver);
	const isAwsS3 = driver === "aws_s3";
	const region = resolveStorageRegion(env);
	const config: S3ClientConfig = {
		region,
		forcePathStyle: isAwsS3 ? false : resolveForcePathStyle(env),
	};
	if (!isAwsS3 && env.STORAGE_ENDPOINT) {
		config.endpoint = env.STORAGE_ENDPOINT;
	}
	const source = resolveStorageCredentialSource(env, runtime);
	if (source === "vercel-oidc") {
		config.credentials = getVercelOidcCredentialProvider(
			resolveVercelOidcSettings(env, region),
		);
	} else if (env.STORAGE_ACCESS_KEY && env.STORAGE_SECRET_KEY) {
		config.credentials = {
			accessKeyId: env.STORAGE_ACCESS_KEY,
			secretAccessKey: env.STORAGE_SECRET_KEY,
		};
	}
	return config;
};

/** Cache key part for the credential source. The access key id is an identifier, not a secret. */
const credentialSignature = (
	env: ClientEnv,
	region: string,
	runtime: StorageRuntime,
): string => {
	const source = resolveStorageCredentialSource(env, runtime);
	if (source === "vercel-oidc") {
		return describeVercelOidcSettings(resolveVercelOidcSettings(env, region));
	}
	return source === "static-keys"
		? `static-keys|${env.STORAGE_ACCESS_KEY}`
		: "default-chain";
};

/**
 * Presigned browser uploads must not carry SDK-computed checksums: with the
 * default `WHEN_SUPPORTED`, the presigner signs `x-amz-checksum-crc32` of the
 * empty body and S3 rejects every real upload (BadDigest).
 */
export const buildPresignUploadClientConfig = (
	env: ClientEnv,
	runtime: StorageRuntime = currentStorageRuntime(),
): S3ClientConfig => ({
	...buildS3ClientConfig(env, runtime),
	requestChecksumCalculation: "WHEN_REQUIRED",
});

function getClient(
	env: StorageEnv = keys(),
	purpose: ClientPurpose = "default",
): S3Client {
	const runtime = currentStorageRuntime();
	const config =
		purpose === "presign-upload"
			? buildPresignUploadClientConfig(env, runtime)
			: buildS3ClientConfig(env, runtime);
	// Re-create the client when the effective config changes (env reloads,
	// tests).
	const signature = [
		env.STORAGE_DRIVER,
		config.region,
		config.endpoint ?? "",
		String(config.forcePathStyle),
		credentialSignature(env, String(config.region), runtime),
	].join("|");
	const cached = _clients.get(purpose);
	if (cached && cached.signature === signature) return cached.client;
	const client = new S3Client(config);
	_clients.set(purpose, { signature, client });
	return client;
}

/** Test seam: drop the memoised clients so the next call re-reads env. */
export function resetStorageClientForTests(): void {
	_clients.clear();
	resetStorageCredentialsForTests();
}

const DEFAULT_OBJECT_CACHE_CONTROL = "public, max-age=31536000";

/** aws_s3 objects are private: never advertise them to shared caches. */
const objectCacheControl = (
	env: Pick<StorageEnv, "STORAGE_DRIVER">,
	requested: string | undefined,
): string => {
	const value = requested ?? DEFAULT_OBJECT_CACHE_CONTROL;
	return env.STORAGE_DRIVER === "aws_s3"
		? value.replace(/\bpublic\b/i, "private")
		: value;
};

export async function uploadFile(
	bucket: string,
	key: string,
	body: Buffer | Uint8Array,
	contentType: string,
	options?: { cacheControl?: string; metadata?: Record<string, string> },
): Promise<string> {
	const env = keys();
	await getClient(env).send(
		new PutObjectCommand({
			...resolveObjectLocation(env, bucket, key),
			Body: body,
			ContentType: contentType,
			CacheControl: objectCacheControl(env, options?.cacheControl),
			Metadata: options?.metadata,
		}),
	);
	return getPublicUrl(bucket, key);
}

export async function downloadFile(
	bucket: string,
	key: string,
): Promise<Buffer> {
	const env = keys();
	const result = await getClient(env).send(
		new GetObjectCommand(resolveObjectLocation(env, bucket, key)),
	);
	const body = result.Body;
	if (!body) {
		throw new Error(`downloadFile: empty body for ${bucket}/${key}`);
	}
	// @aws-sdk returns a Node Readable stream in Node runtime — fold into a Buffer.
	// biome-ignore lint/suspicious/noExplicitAny: AWS SDK stream body polymorphic types
	const stream = body as any;
	if (typeof stream.transformToByteArray === "function") {
		const bytes = (await stream.transformToByteArray()) as Uint8Array;
		return Buffer.from(bytes);
	}
	const chunks: Buffer[] = [];
	for await (const chunk of stream as AsyncIterable<Uint8Array | Buffer>) {
		chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
	}
	return Buffer.concat(chunks);
}

/**
 * Storage-shaped URL that is persisted for an object (unchanged contract).
 * aws_s3 without STORAGE_PUBLIC_URL uses the canonical S3 URL of the
 * physical object instead of a host-less "/<bucket>/<key>" path.
 */
export function getPublicUrl(bucket: string, key: string): string {
	const env = keys();
	if (env.STORAGE_DRIVER === "aws_s3") {
		// Same STORAGE_BUCKET requirement as every object operation.
		resolveObjectLocation(env, bucket, key);
	}
	const base =
		env.STORAGE_PUBLIC_URL ??
		(env.STORAGE_DRIVER === "aws_s3"
			? (canonicalS3PublicBase(env) ?? "")
			: (env.STORAGE_ENDPOINT ?? ""));
	return `${base.replace(/\/$/, "")}/${bucket}/${key}`;
}

export interface PresignGetOptions {
	readonly expiresInSeconds: number;
	/** Overrides the stored Cache-Control on the object response. */
	readonly responseCacheControl?: string;
	readonly responseContentDisposition?: string;
	/**
	 * Quantise the signing date to this window so repeat requests in the
	 * window produce the same URL (browser cache reuse).
	 */
	readonly signingWindowSeconds?: number;
	/** Test seam. */
	readonly now?: Date;
}

const quantise = (now: Date, windowSeconds: number | undefined): Date => {
	if (!windowSeconds || windowSeconds <= 0) return now;
	const windowMs = windowSeconds * 1000;
	return new Date(Math.floor(now.getTime() / windowMs) * windowMs);
};

/**
 * Presigned GET for a logical `(bucket, key)` (BORD-1109). On the Vercel OIDC
 * path a TTL longer than the role session covers throws (review N2).
 */
export async function createPresignedGetUrl(
	bucket: string,
	key: string,
	options: PresignGetOptions,
): Promise<string> {
	const env = keys();
	assertPresignTtlCoveredBySession(env, options.expiresInSeconds);
	const command = new GetObjectCommand({
		...resolveObjectLocation(env, bucket, key),
		...(options.responseCacheControl
			? { ResponseCacheControl: options.responseCacheControl }
			: {}),
		...(options.responseContentDisposition
			? { ResponseContentDisposition: options.responseContentDisposition }
			: {}),
	});
	return awsGetSignedUrl(getClient(env), command, {
		expiresIn: options.expiresInSeconds,
		signingDate: quantise(
			options.now ?? new Date(),
			options.signingWindowSeconds,
		),
	});
}

export async function getSignedUrl(
	bucket: string,
	key: string,
	expiresInSeconds = DEFAULT_SIGNED_URL_TTL_SECONDS,
): Promise<string> {
	return createPresignedGetUrl(bucket, key, { expiresInSeconds });
}

const toObjectRef = (
	reference: string | StorageObjectRef,
): StorageObjectRef | null =>
	typeof reference === "string"
		? (parseStorageReference(reference) ?? parseMediaS3Key(reference))
		: reference;

/**
 * Presigned GET for a provider (Meta) to fetch media at send time.
 * Mint it at dispatch, never persist it. TTL defaults to
 * STORAGE_PROVIDER_URL_TTL_SECONDS (3600 s).
 *
 * `reference` is a `{ bucket, key }`, a media_s3_key ("<bucket>/<key>"), a
 * stored storage URL (current or legacy host) or an /api/media URL. Only
 * media buckets are signed (never contact-import CSVs).
 * `expectedWorkspaceId` refuses objects owned by another workspace, so a
 * crafted link cannot exfiltrate another tenant's media through a send.
 */
export async function getProviderFetchUrl(
	reference: string | StorageObjectRef,
	ttlSeconds?: number,
	options?: { readonly expectedWorkspaceId?: string; readonly now?: Date },
): Promise<string> {
	const ref = toObjectRef(reference);
	if (!ref) {
		throw new Error("getProviderFetchUrl: not a storage object reference");
	}
	if (!isServableMediaBucket(ref.bucket)) {
		throw new Error("getProviderFetchUrl: not a media bucket");
	}
	if (options?.expectedWorkspaceId) {
		const owner = workspaceIdForStorageKey(ref.key);
		if (owner !== options.expectedWorkspaceId.toLowerCase()) {
			throw new Error("getProviderFetchUrl: object belongs to another scope");
		}
	}
	return createPresignedGetUrl(ref.bucket, ref.key, {
		expiresInSeconds: ttlSeconds ?? resolveProviderUrlTtlSeconds(keys()),
		now: options?.now,
	});
}

/**
 * Drop-in for send paths that pass a stored media URL to Meta as `{ link }`
 * (BORD-1109).
 *
 * - `/api/media/...` URLs (persisted while the flag was on) are always
 *   presigned, flag or not: a provider can never fetch the auth-gated route.
 *   Only relative ones and ones on the app origin (NEXT_PUBLIC_APP_URL): the
 *   same path on another origin is an external link, in both flag states.
 * - Other storage URLs are presigned only with STORAGE_PRIVATE_MEDIA=true.
 * - External links, non-media buckets and objects outside `workspaceId` are
 *   returned unchanged (the provider fetch then fails closed).
 */
export async function resolveProviderMediaUrl(
	url: string,
	options: {
		readonly workspaceId: string;
		readonly s3Key?: string | null;
		readonly ttlSeconds?: number;
	},
): Promise<string> {
	const routeRef = parseMediaRouteUrl(url);
	if (!routeRef && !isPrivateMediaEnabled()) return url;
	const ref =
		parseMediaS3Key(options.s3Key) ??
		routeRef ??
		(hasForeignMediaRoutePath(url) ? null : parseStorageReference(url));
	if (!ref || !isServableMediaBucket(ref.bucket)) return url;
	if (workspaceIdForStorageKey(ref.key) !== options.workspaceId.toLowerCase()) {
		return url;
	}
	return getProviderFetchUrl(ref, options.ttlSeconds);
}

/** An `/api/media/...` path that parseMediaRouteUrl rejected for its origin. */
function hasForeignMediaRoutePath(url: string): boolean {
	try {
		return parseMediaRoutePath(new URL(url, "http://relative.invalid").pathname)
			? parseMediaRouteUrl(url) === null
			: false;
	} catch {
		return false;
	}
}

export class PresignedUploadError extends Error {
	constructor(
		readonly code:
			| "invalid_content_type"
			| "invalid_content_length"
			| "file_too_large",
	) {
		super(code);
		this.name = "PresignedUploadError";
	}
}

export interface PresignedUpload {
	readonly method: "PUT";
	readonly url: string;
	/** Headers the browser must send unchanged (they are signed). */
	readonly headers: Readonly<Record<string, string>>;
	readonly bucket: string;
	readonly key: string;
	readonly expiresAt: string;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: header injection guard
const CONTENT_TYPE_PATTERN = /^[\w.+-]+\/[\w.+-]+(?:;[^\u0000-\u001f]*)?$/;

/**
 * Presigned PUT for browser-direct uploads (BORD-1109 / PLT-08).
 * Content-Type and Content-Length are signed headers, so S3 rejects an
 * upload of another type or size; `maxBytes` is enforced before signing.
 * Signed with a `requestChecksumCalculation: "WHEN_REQUIRED"` client so no
 * empty-body checksum is baked into the URL.
 */
export async function createPresignedUpload(input: {
	readonly bucket: string;
	readonly key: string;
	readonly contentType: string;
	readonly contentLength: number;
	readonly maxBytes: number;
	readonly expiresInSeconds?: number;
	readonly now?: Date;
}): Promise<PresignedUpload> {
	if (!CONTENT_TYPE_PATTERN.test(input.contentType)) {
		throw new PresignedUploadError("invalid_content_type");
	}
	if (!Number.isSafeInteger(input.contentLength) || input.contentLength <= 0) {
		throw new PresignedUploadError("invalid_content_length");
	}
	if (input.contentLength > input.maxBytes) {
		throw new PresignedUploadError("file_too_large");
	}
	const env = keys();
	const expiresIn = input.expiresInSeconds ?? DEFAULT_UPLOAD_URL_TTL_SECONDS;
	assertPresignTtlCoveredBySession(env, expiresIn);
	const now = input.now ?? new Date();
	const command = new PutObjectCommand({
		...resolveObjectLocation(env, input.bucket, input.key),
		ContentType: input.contentType,
		ContentLength: input.contentLength,
	});
	const url = await awsGetSignedUrl(getClient(env, "presign-upload"), command, {
		expiresIn,
		signingDate: now,
		signableHeaders: new Set(["content-type", "content-length"]),
	});
	return {
		method: "PUT",
		url,
		headers: { "Content-Type": input.contentType },
		bucket: input.bucket,
		key: input.key,
		expiresAt: new Date(now.getTime() + expiresIn * 1000).toISOString(),
	};
}

export async function deleteFile(bucket: string, key: string): Promise<void> {
	const env = keys();
	await getClient(env).send(
		new DeleteObjectCommand(resolveObjectLocation(env, bucket, key)),
	);
}

export async function listFiles(
	bucket: string,
	prefix: string,
	maxKeys = 100,
): Promise<
	Array<{ key: string; size: number; lastModified: Date | undefined }>
> {
	const env = keys();
	const location = resolveObjectLocation(env, bucket, prefix);
	// Strip the logical-bucket prefix again so callers keep logical keys.
	const physicalPrefix = location.Key.slice(
		0,
		location.Key.length - prefix.length,
	);
	const result = await getClient(env).send(
		new ListObjectsV2Command({
			Bucket: location.Bucket,
			Prefix: location.Key,
			MaxKeys: maxKeys,
		}),
	);
	return (result.Contents ?? []).map((obj) => ({
		key: (obj.Key ?? "").slice(physicalPrefix.length),
		size: obj.Size ?? 0,
		lastModified: obj.LastModified,
	}));
}
