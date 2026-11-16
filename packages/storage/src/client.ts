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
	parseMediaS3Key,
	parseStorageReference,
	type StorageObjectRef,
	workspaceIdForStorageKey,
} from "./media-url";

let _client: S3Client | null = null;
let _clientSignature: string | null = null;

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
>;

/**
 * S3 client config for the selected driver (BORD-1109).
 *
 * - s3_compatible (MinIO): env endpoint, path-style, static keys. Unchanged.
 * - aws_s3: no endpoint (SDK regional endpoint), virtual-hosted style,
 *   STORAGE_REGION required, credentials optional so the default provider
 *   chain (ECS task role, env, web identity) applies when no keys are set.
 */
export const buildS3ClientConfig = (env: ClientEnv): S3ClientConfig => {
	const driver = env.STORAGE_DRIVER ?? "s3_compatible";
	assertS3CompatibleDriver(driver);
	const config: S3ClientConfig = {
		region: resolveStorageRegion(env),
		forcePathStyle: resolveForcePathStyle(env),
	};
	if (driver !== "aws_s3" && env.STORAGE_ENDPOINT) {
		config.endpoint = env.STORAGE_ENDPOINT;
	}
	if (env.STORAGE_ACCESS_KEY && env.STORAGE_SECRET_KEY) {
		config.credentials = {
			accessKeyId: env.STORAGE_ACCESS_KEY,
			secretAccessKey: env.STORAGE_SECRET_KEY,
		};
	}
	return config;
};

function getClient(env: StorageEnv = keys()): S3Client {
	const config = buildS3ClientConfig(env);
	// Re-create the client when the effective config changes (env reloads,
	// tests). The access key id is an identifier, not a secret.
	const signature = [
		env.STORAGE_DRIVER,
		config.region,
		config.endpoint ?? "",
		String(config.forcePathStyle),
		env.STORAGE_ACCESS_KEY ?? "default-chain",
	].join("|");
	if (_client && _clientSignature === signature) return _client;
	_client = new S3Client(config);
	_clientSignature = signature;
	return _client;
}

/** Test seam: drop the memoised client so the next call re-reads env. */
export function resetStorageClientForTests(): void {
	_client = null;
	_clientSignature = null;
}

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
			CacheControl: options?.cacheControl ?? "public, max-age=31536000",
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

/** Presigned GET for a logical `(bucket, key)` (BORD-1109). */
export async function createPresignedGetUrl(
	bucket: string,
	key: string,
	options: PresignGetOptions,
): Promise<string> {
	const env = keys();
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
	expiresInSeconds = 3600,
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
 * stored storage URL (current or legacy host) or an /api/media URL.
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
 * Drop-in for send paths that today pass a stored media URL to Meta as
 * `{ link }` (BORD-1109). Flag off, or a link that is not one of our storage
 * objects (external URL): returns `url` unchanged. Flag on: a presigned GET
 * minted now. Objects outside `workspaceId` are never signed (returned
 * unchanged, so the provider fetch fails closed).
 */
export async function resolveProviderMediaUrl(
	url: string,
	options: {
		readonly workspaceId: string;
		readonly s3Key?: string | null;
		readonly ttlSeconds?: number;
	},
): Promise<string> {
	if (!isPrivateMediaEnabled()) return url;
	const ref = parseMediaS3Key(options.s3Key) ?? parseStorageReference(url);
	if (!ref) return url;
	if (workspaceIdForStorageKey(ref.key) !== options.workspaceId.toLowerCase()) {
		return url;
	}
	return getProviderFetchUrl(ref, options.ttlSeconds);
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
	const expiresIn = input.expiresInSeconds ?? 300;
	const now = input.now ?? new Date();
	const command = new PutObjectCommand({
		...resolveObjectLocation(env, input.bucket, input.key),
		ContentType: input.contentType,
		ContentLength: input.contentLength,
	});
	const url = await awsGetSignedUrl(getClient(env), command, {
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
