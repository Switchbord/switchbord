import {
	GetObjectCommand,
	type GetObjectCommandOutput,
	NoSuchKey,
	PutObjectCommand,
	S3Client,
} from "@aws-sdk/client-s3";
import {
	type AwsCredentials,
	assertAwsRegion,
	buildAwsClientConfig,
} from "./aws-config";
import { QueueConfigError } from "./errors";
import { RAW_WEBHOOK_PREFIX } from "./messages";

/**
 * Raw webhook body store (ADR Q §3.1, §3.4, §3.5): the ingress Lambda puts the
 * exact bytes, the worker ingest consumer gets them back. Keys come from
 * buildRawWebhookKey, so the same body always lands on the same key.
 */

export type S3RequestOptions = { readonly abortSignal?: AbortSignal };

/** The slice of S3Client the store uses (inject a fake in tests). */
export type S3ClientLike = {
	send(
		command: PutObjectCommand | GetObjectCommand,
		options?: S3RequestOptions,
	): Promise<unknown>;
};

export type RawWebhookMetadata = Readonly<Record<string, string>>;

export type RawWebhookPut = {
	readonly key: string;
	readonly body: Uint8Array;
	/** Lowercase hex SHA-256 of `body`; must match the key. */
	readonly sha256: string;
	/** S3 user metadata (RAW_METADATA_KEYS). Lowercase keys, printable ASCII values. */
	readonly metadata: RawWebhookMetadata;
	readonly signal?: AbortSignal;
};

export type RawWebhookObject = {
	readonly body: Buffer;
	readonly metadata: RawWebhookMetadata;
};

export type RawWebhookStore = {
	readonly bucket: string;
	/** PutObject with ChecksumSHA256, so S3 rejects bytes that do not match the hash. */
	put(input: RawWebhookPut): Promise<void>;
	/**
	 * The object, or `null` for NoSuchKey. Other errors throw. Without
	 * s3:ListBucket S3 answers a missing key with 403 AccessDenied, which
	 * throws too: callers treat it as transient.
	 */
	get(
		key: string,
		options?: { readonly signal?: AbortSignal },
	): Promise<RawWebhookObject | null>;
};

export type RawWebhookStoreOptions = {
	readonly region: string;
	readonly bucket: string;
	/** Omit for the SDK default chain (ECS task role, Lambda role). */
	readonly credentials?: AwsCredentials;
	/**
	 * Bound for ONE attempt (default 5000 ms). The SDK retries, so a put or
	 * get can take up to `maxAttempts × requestTimeoutMs` plus backoff; pass
	 * `signal` (e.g. `AbortSignal.timeout(ms)`) for a hard deadline.
	 */
	readonly requestTimeoutMs?: number;
	/** Attempts per call, a whole number from 1 to 5 (default 3, the SDK standard; 1 = no retry). */
	readonly maxAttempts?: number;
	/** A pre-built client: it brings its own timeouts and attempts. */
	readonly client?: S3ClientLike;
};

const RAW_WEBHOOK_KEY =
	/^webhook-raw\/\d{4}\/\d{2}\/\d{2}\/([0-9a-f]{64})\.json$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const METADATA_KEY = /^[a-z0-9][a-z0-9-]{0,63}$/;
const METADATA_VALUE = /^[\x20-\x7e]*$/;
/** S3 limit for user metadata: keys + values, UTF-8 bytes. */
const MAX_METADATA_BYTES = 2048;
const MAX_KEY_LENGTH = 1024;

const validateMetadata = (
	metadata: RawWebhookMetadata,
): Record<string, string> => {
	if (typeof metadata !== "object" || metadata === null) {
		throw new RangeError("metadata must be an object of strings.");
	}
	let bytes = 0;
	const checked: Record<string, string> = {};
	for (const [key, value] of Object.entries(metadata)) {
		if (!METADATA_KEY.test(key)) {
			throw new RangeError(
				"metadata keys must be lowercase letters, digits and hyphens.",
			);
		}
		if (typeof value !== "string" || !METADATA_VALUE.test(value)) {
			throw new RangeError("metadata values must be printable ASCII strings.");
		}
		bytes += key.length + value.length;
		checked[key] = value;
	}
	if (bytes > MAX_METADATA_BYTES) {
		throw new RangeError(
			`metadata must stay within ${MAX_METADATA_BYTES} bytes.`,
		);
	}
	return checked;
};

const isNoSuchKey = (error: unknown): boolean =>
	error instanceof NoSuchKey ||
	(typeof error === "object" &&
		error !== null &&
		(error as { name?: unknown }).name === "NoSuchKey");

const requestOptions = (
	signal: AbortSignal | undefined,
): S3RequestOptions | undefined =>
	signal ? { abortSignal: signal } : undefined;

export const createRawWebhookStore = ({
	region,
	bucket,
	credentials,
	requestTimeoutMs,
	maxAttempts,
	client,
}: RawWebhookStoreOptions): RawWebhookStore => {
	const bucketRegion = assertAwsRegion(region);
	if (typeof bucket !== "string" || !BUCKET_NAME.test(bucket)) {
		throw new QueueConfigError(
			"INGEST_RAW_BUCKET must be an S3 bucket name (3-63 lowercase letters, digits, dots, hyphens).",
		);
	}
	const s3: S3ClientLike =
		client ??
		(() => {
			const sdk = new S3Client(
				buildAwsClientConfig({
					region: bucketRegion,
					credentials,
					requestTimeoutMs,
					maxAttempts,
				}),
			);
			return {
				send: (command, options) => sdk.send(command as never, options),
			};
		})();

	return {
		bucket,

		async put({ key, body, sha256, metadata, signal }) {
			if (typeof sha256 !== "string" || !SHA256_HEX.test(sha256)) {
				throw new RangeError("sha256 must be 64 lowercase hex characters.");
			}
			const match = typeof key === "string" ? RAW_WEBHOOK_KEY.exec(key) : null;
			if (!match || match[1] !== sha256) {
				throw new RangeError(
					"key must be the raw webhook key of this sha256 (buildRawWebhookKey).",
				);
			}
			if (!(body instanceof Uint8Array)) {
				throw new RangeError("body must be bytes (Uint8Array).");
			}
			await s3.send(
				new PutObjectCommand({
					Bucket: bucket,
					Key: key,
					Body: body,
					ContentType: "application/json",
					ChecksumSHA256: Buffer.from(sha256, "hex").toString("base64"),
					Metadata: validateMetadata(metadata),
				}),
				requestOptions(signal),
			);
		},

		async get(key, { signal } = {}) {
			if (
				typeof key !== "string" ||
				!key.startsWith(RAW_WEBHOOK_PREFIX) ||
				key.length > MAX_KEY_LENGTH
			) {
				throw new RangeError(`key must be under ${RAW_WEBHOOK_PREFIX}.`);
			}
			let output: GetObjectCommandOutput | undefined;
			try {
				output = (await s3.send(
					// ChecksumMode makes S3 return the stored SHA-256 and the SDK verify the body.
					new GetObjectCommand({
						Bucket: bucket,
						Key: key,
						ChecksumMode: "ENABLED",
					}),
					requestOptions(signal),
				)) as GetObjectCommandOutput | undefined;
			} catch (error) {
				if (isNoSuchKey(error)) return null;
				throw error;
			}
			if (!output?.Body) {
				throw new Error("S3 returned no body for the raw webhook object.");
			}
			const bytes = await output.Body.transformToByteArray();
			return {
				body: Buffer.from(bytes),
				metadata: { ...(output.Metadata ?? {}) },
			};
		},
	};
};
