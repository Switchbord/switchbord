import {
	GetSecretValueCommand,
	type GetSecretValueCommandOutput,
	PutSecretValueCommand,
	type PutSecretValueCommandOutput,
	SecretsManagerClient,
} from "@aws-sdk/client-secrets-manager";
import {
	type AwsCredentials,
	assertAwsRegion,
	buildAwsClientConfig,
} from "./aws-config";
import { QueueConfigError } from "./errors";

/**
 * Edge key set (ADR Q §3.1, §3.6): the Meta app secrets the ingress Lambda
 * verifies `X-Hub-Signature-256` against, without a database. One key for the
 * platform app and one per BYO tenant app (`ws:<workspace uuid>`), stored as
 * JSON in Secrets Manager (`sb12/ingress/meta-webhook`).
 *
 * Validation errors name the field by index and never contain a value (ids
 * included: a swapped field could put a secret there).
 */

export const EDGE_KEY_SET_VERSION = 1;
export const EDGE_KEY_SET_MAX_KEYS = 64;
export const EDGE_KEY_MIN_SECRET_LENGTH = 16;
const MAX_SECRET_LENGTH = 1024;
const MAX_VERIFY_TOKEN_LENGTH = 512;
const MAX_SECRET_ID_LENGTH = 2048;
const EDGE_KEY_ID =
	/^(?:platform|ws:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

export class EdgeKeySetError extends Error {
	override name = "EdgeKeySetError";
}

export type EdgeKey = {
	/** `platform` or `ws:<workspace uuid>` (lowercase). */
	readonly id: string;
	/** Meta app secret (HMAC key), at least 16 characters. */
	readonly appSecret: string;
	/** GET `hub.verify_token` accepted for this key, when set. */
	readonly verifyToken?: string;
};

export type EdgeKeySet = {
	readonly version: 1;
	/** 1 to 64 keys, unique ids. */
	readonly keys: readonly EdgeKey[];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const parseEdgeKey = (key: unknown, index: number): EdgeKey => {
	const at = `keys[${index}]`;
	if (!isRecord(key)) throw new EdgeKeySetError(`${at} must be an object.`);
	const { id, appSecret, verifyToken } = key;
	if (typeof id !== "string" || !EDGE_KEY_ID.test(id)) {
		throw new EdgeKeySetError(
			`${at}.id must be "platform" or "ws:<workspace uuid>" (lowercase).`,
		);
	}
	if (
		typeof appSecret !== "string" ||
		appSecret.length < EDGE_KEY_MIN_SECRET_LENGTH ||
		appSecret.length > MAX_SECRET_LENGTH
	) {
		throw new EdgeKeySetError(
			`${at}.appSecret must be a string of ${EDGE_KEY_MIN_SECRET_LENGTH} to ${MAX_SECRET_LENGTH} characters.`,
		);
	}
	if (verifyToken === undefined || verifyToken === null) {
		return { id, appSecret };
	}
	if (
		typeof verifyToken !== "string" ||
		verifyToken.length === 0 ||
		verifyToken.length > MAX_VERIFY_TOKEN_LENGTH
	) {
		throw new EdgeKeySetError(
			`${at}.verifyToken must be a string of 1 to ${MAX_VERIFY_TOKEN_LENGTH} characters when set.`,
		);
	}
	return { id, appSecret, verifyToken };
};

/**
 * Validates and normalises an edge key set (a JSON string or a parsed value).
 * Unknown fields are ignored, so a newer writer does not break older readers;
 * `version` guards breaking changes. Throws EdgeKeySetError.
 */
export const parseEdgeKeySet = (json: unknown): EdgeKeySet => {
	let value: unknown = json;
	if (typeof json === "string") {
		try {
			value = JSON.parse(json);
		} catch {
			// JSON.parse messages quote the input: never attach or rethrow them.
			throw new EdgeKeySetError("Edge key set is not valid JSON.");
		}
	}
	if (!isRecord(value)) {
		throw new EdgeKeySetError("Edge key set must be a JSON object.");
	}
	if (value.version !== EDGE_KEY_SET_VERSION) {
		throw new EdgeKeySetError(
			`Edge key set version must be ${EDGE_KEY_SET_VERSION}.`,
		);
	}
	const { keys } = value;
	if (
		!Array.isArray(keys) ||
		keys.length === 0 ||
		keys.length > EDGE_KEY_SET_MAX_KEYS
	) {
		throw new EdgeKeySetError(
			`Edge key set keys must be an array of 1 to ${EDGE_KEY_SET_MAX_KEYS} keys.`,
		);
	}
	const seen = new Set<string>();
	const parsed = keys.map((key, index) => {
		const edgeKey = parseEdgeKey(key, index);
		if (seen.has(edgeKey.id)) {
			throw new EdgeKeySetError(`keys[${index}].id duplicates an earlier key.`);
		}
		seen.add(edgeKey.id);
		return edgeKey;
	});
	return { version: EDGE_KEY_SET_VERSION, keys: parsed };
};

export type SecretsManagerRequestOptions = {
	readonly abortSignal?: AbortSignal;
};

/** The slice of SecretsManagerClient used here (inject a fake in tests). */
export type SecretsManagerClientLike = {
	send(
		command: GetSecretValueCommand | PutSecretValueCommand,
		options?: SecretsManagerRequestOptions,
	): Promise<unknown>;
};

export type EdgeKeySetClientOptions = {
	readonly region: string;
	/** Secret name or ARN (INGRESS_EDGE_KEYS_SECRET_ARN). */
	readonly secretId: string;
	/** Omit for the SDK default chain (Lambda role, operator profile). */
	readonly credentials?: AwsCredentials;
	/**
	 * Bound for ONE attempt (default 5000 ms). The SDK retries, so a fetch or
	 * write can take up to `maxAttempts × requestTimeoutMs` plus backoff; pass
	 * `signal` (e.g. `AbortSignal.timeout(ms)`) for a hard deadline.
	 */
	readonly requestTimeoutMs?: number;
	/** Attempts per call, a whole number from 1 to 5 (default 3, the SDK standard; 1 = no retry). */
	readonly maxAttempts?: number;
	/**
	 * A pre-built client: it brings its own timeouts and attempts. Build a
	 * long-lived one with createSecretsManagerClient to keep the bounds.
	 */
	readonly client?: SecretsManagerClientLike;
	readonly signal?: AbortSignal;
};

export type SecretsManagerClientOptions = {
	readonly region: string;
	readonly credentials?: AwsCredentials;
	/** Per attempt (default 5000 ms); see EdgeKeySetClientOptions. */
	readonly requestTimeoutMs?: number;
	/** Attempts per call, 1-5 (default 3). */
	readonly maxAttempts?: number;
};

/**
 * A Secrets Manager client with the shared bounds (buildAwsClientConfig).
 * Create one per container and pass it as `client`, so a refetch reuses the
 * connection instead of building a client per call.
 */
export const createSecretsManagerClient = ({
	region,
	credentials,
	requestTimeoutMs,
	maxAttempts,
}: SecretsManagerClientOptions): SecretsManagerClientLike => {
	const sdk = new SecretsManagerClient(
		buildAwsClientConfig({
			region: assertAwsRegion(region),
			credentials,
			requestTimeoutMs,
			maxAttempts,
		}),
	);
	return { send: (command, options) => sdk.send(command as never, options) };
};

const secretsClient = ({
	region,
	secretId,
	credentials,
	requestTimeoutMs,
	maxAttempts,
	client,
}: EdgeKeySetClientOptions): SecretsManagerClientLike => {
	const secretsRegion = assertAwsRegion(region);
	if (
		typeof secretId !== "string" ||
		secretId.trim().length === 0 ||
		secretId.length > MAX_SECRET_ID_LENGTH
	) {
		throw new QueueConfigError(
			"The edge key secret id (INGRESS_EDGE_KEYS_SECRET_ARN) must be a secret name or ARN.",
		);
	}
	if (client) return client;
	return createSecretsManagerClient({
		region: secretsRegion,
		credentials,
		requestTimeoutMs,
		maxAttempts,
	});
};

const requestOptions = (
	signal: AbortSignal | undefined,
): SecretsManagerRequestOptions | undefined =>
	signal ? { abortSignal: signal } : undefined;

/** Reads and validates the current edge key set. Secrets Manager errors propagate (fail closed). */
export const fetchEdgeKeySet = async (
	options: EdgeKeySetClientOptions,
): Promise<EdgeKeySet> => {
	const secrets = secretsClient(options);
	const output = (await secrets.send(
		new GetSecretValueCommand({ SecretId: options.secretId }),
		requestOptions(options.signal),
	)) as GetSecretValueCommandOutput | undefined;
	if (typeof output?.SecretString !== "string") {
		throw new EdgeKeySetError("Edge key secret has no SecretString value.");
	}
	return parseEdgeKeySet(output.SecretString);
};

/** Validates, then stores the set as a new secret version (ops CLI, ADR §3.6). */
export const writeEdgeKeySet = async ({
	set,
	...options
}: EdgeKeySetClientOptions & { readonly set: EdgeKeySet }): Promise<{
	readonly versionId: string | null;
}> => {
	const normalised = parseEdgeKeySet(set);
	const secrets = secretsClient(options);
	const output = (await secrets.send(
		new PutSecretValueCommand({
			SecretId: options.secretId,
			SecretString: JSON.stringify(normalised),
		}),
		requestOptions(options.signal),
	)) as PutSecretValueCommandOutput | undefined;
	return { versionId: output?.VersionId ?? null };
};
