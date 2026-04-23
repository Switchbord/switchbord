import {
	DeleteObjectCommand,
	GetObjectCommand,
	ListObjectsV2Command,
	PutObjectCommand,
	S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl as awsGetSignedUrl } from "@aws-sdk/s3-request-presigner";
import { keys } from "./keys";

let _client: S3Client | null = null;

function getClient(): S3Client {
	if (_client) return _client;
	const env = keys();
	_client = new S3Client({
		region: env.STORAGE_REGION ?? "eu-central-1",
		endpoint: env.STORAGE_ENDPOINT,
		credentials:
			env.STORAGE_ACCESS_KEY && env.STORAGE_SECRET_KEY
				? {
						accessKeyId: env.STORAGE_ACCESS_KEY,
						secretAccessKey: env.STORAGE_SECRET_KEY,
					}
				: undefined,
		forcePathStyle: true, // required for MinIO and Supabase Storage S3 API
	});
	return _client;
}

export async function uploadFile(
	bucket: string,
	key: string,
	body: Buffer | Uint8Array,
	contentType: string,
	options?: { cacheControl?: string; metadata?: Record<string, string> },
): Promise<string> {
	await getClient().send(
		new PutObjectCommand({
			Bucket: bucket,
			Key: key,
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
	const result = await getClient().send(
		new GetObjectCommand({ Bucket: bucket, Key: key }),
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

export function getPublicUrl(bucket: string, key: string): string {
	const env = keys();
	const base = env.STORAGE_PUBLIC_URL ?? env.STORAGE_ENDPOINT ?? "";
	return `${base}/${bucket}/${key}`;
}

export async function getSignedUrl(
	bucket: string,
	key: string,
	expiresInSeconds = 3600,
): Promise<string> {
	const command = new GetObjectCommand({ Bucket: bucket, Key: key });
	return awsGetSignedUrl(getClient(), command, { expiresIn: expiresInSeconds });
}

export async function deleteFile(bucket: string, key: string): Promise<void> {
	await getClient().send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

export async function listFiles(
	bucket: string,
	prefix: string,
	maxKeys = 100,
): Promise<
	Array<{ key: string; size: number; lastModified: Date | undefined }>
> {
	const result = await getClient().send(
		new ListObjectsV2Command({
			Bucket: bucket,
			Prefix: prefix,
			MaxKeys: maxKeys,
		}),
	);
	return (result.Contents ?? []).map((obj) => ({
		key: obj.Key ?? "",
		size: obj.Size ?? 0,
		lastModified: obj.LastModified,
	}));
}
