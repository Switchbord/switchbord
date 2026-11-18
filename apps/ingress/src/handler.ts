/**
 * sb12-ingress: the Meta webhook ingress Lambda (ADR Q §3.4, BORD-1110).
 *
 * API Gateway HTTP API (payload 2.0) → this handler → S3 raw body + SQS C3
 * ingest message, with no database in the ACK path.
 *
 * POST /webhooks/{meta,whatsapp}: decode the body (base64 when flagged), cap it
 * (INGRESS_MAX_BODY_BYTES) → require a well-formed X-Hub-Signature-256 →
 * verify it against every key of the edge key set (Secrets Manager, cached) →
 * no match: 401 and nothing is stored → match: PutObject of the exact bytes
 * under webhook-raw/yyyy/mm/dd/<sha256>.json, then SendMessage
 * {s3Key, sha256, receivedAt, phoneNumberId} → 200 {"ok":true}. Any AWS error
 * is 503 (Meta retries; the PUT is idempotent by key). The worker ingest
 * consumer (Q5) re-checks the signature with the tenant's own secret.
 *
 * GET: Meta's verify handshake against the keys' verify tokens.
 *
 * Logs: one JSON line per request (ADR Appendix B events and reasons; a
 * CloudWatch metric filter matches them literally) with a 12-hex sha256 prefix,
 * byte count, source, matched key id and latency. Never the body, signature,
 * secrets, verify token, query string, phone ids or headers.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import {
	buildRawWebhookKey,
	type IngestMessage,
	type IngressRejectReason,
	ingestMessageSchema,
	QUEUE_LOG_EVENTS,
	RAW_METADATA_KEYS,
	type WebhookSource,
} from "@repo/queue";
import {
	type EdgeKeySet,
	fetchEdgeKeySet,
	type SecretsManagerClientLike,
} from "@repo/queue/edge-keys";
import {
	extractUnambiguousPhoneNumberId,
	isWellFormedMetaSignature,
	sha256Hex,
	verifyMetaSignature,
} from "@repo/queue/meta";
import {
	createRawWebhookStore,
	type RawWebhookStore,
	type S3ClientLike,
} from "@repo/queue/raw-store";
import {
	createSqsTransport,
	type SqsClientLike,
	type SqsTransport,
} from "@repo/queue/sqs";
import {
	type IngressConfig,
	type IngressEnv,
	readIngressConfig,
} from "./config";
import { createEdgeKeyCache, type EdgeKeyCache } from "./edge-key-cache";

/** The slice of API Gateway's APIGatewayProxyEventV2 this handler reads. */
export type IngressEvent = {
	readonly version?: string;
	readonly routeKey?: string;
	readonly rawPath?: string;
	readonly rawQueryString?: string;
	/** Header names arrive lower-cased (payload 2.0). */
	readonly headers?: Readonly<Record<string, string | undefined>>;
	readonly requestContext?: {
		readonly http?: { readonly method?: string; readonly path?: string };
	};
	readonly body?: string | null;
	readonly isBase64Encoded?: boolean;
};

/** The slice of the Lambda context used for the request deadline. */
export type IngressContext = {
	readonly getRemainingTimeInMillis?: () => number;
};

export type IngressResponse = {
	readonly statusCode: number;
	readonly headers: Readonly<Record<string, string>>;
	readonly body: string;
	readonly isBase64Encoded: false;
};

/** Injected in tests; production uses the SDK clients @repo/queue creates. */
export type IngressClients = {
	readonly s3?: S3ClientLike;
	readonly sqs?: SqsClientLike;
	readonly secretsManager?: SecretsManagerClientLike;
};

export type IngressDeps = {
	/** Default `process.env`, read on the first request only. */
	readonly env?: IngressEnv;
	/** Default `Date.now`. */
	readonly now?: () => number;
	/** One JSON line per call. Default `console.log`. */
	readonly log?: (line: string) => void;
	readonly clients?: IngressClients;
};

/** ADR §3.4 budget: SDK calls 2 s each, Lambda and integration timeout 10 s. */
const AWS_REQUEST_TIMEOUT_MS = 2000;
const REQUEST_DEADLINE_MS = 8000;
/** Kept free of the Lambda timeout so the 503 is still sent. */
const DEADLINE_MARGIN_MS = 1000;
const MIN_DEADLINE_MS = 100;

const ROUTES: Readonly<Record<string, WebhookSource>> = {
	"/webhooks/meta": "meta",
	"/webhooks/whatsapp": "whatsapp",
};
const SIGNATURE_HEADER = "x-hub-signature-256";
/** Parity with apps/api: used only when x-hub-signature-256 is absent. */
const FALLBACK_SIGNATURE_HEADER = "x-meta-signature";
const CHALLENGE = /^[A-Za-z0-9_-]{1,128}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ERROR_NAME = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;
/** ingestMessageSchema bound for phoneNumberId. */
const MAX_PHONE_NUMBER_ID_LENGTH = 128;
const SHA256_LOG_PREFIX = 12;

type LogRecord = {
	readonly event: string;
	readonly reason?: IngressRejectReason;
	readonly source?: WebhookSource;
	readonly stage?: "config" | "edge_keys" | "message" | "s3" | "sqs";
	readonly errorName?: string;
	readonly sha256?: string;
	readonly bodyBytes?: number;
	readonly edgeKey?: string;
};

type Emit = (record: LogRecord) => void;

type Runtime = {
	readonly config: IngressConfig;
	readonly rawStore: RawWebhookStore;
	readonly sqs: SqsTransport;
	readonly keys: EdgeKeyCache;
};

const BASE_HEADERS = {
	"cache-control": "no-store",
	"x-content-type-options": "nosniff",
};

const jsonResponse = (
	statusCode: number,
	body: Record<string, unknown>,
	headers: Record<string, string> = {},
): IngressResponse => ({
	statusCode,
	headers: {
		"content-type": "application/json; charset=utf-8",
		...BASE_HEADERS,
		...headers,
	},
	body: JSON.stringify(body),
	isBase64Encoded: false,
});

const accepted = () => jsonResponse(200, { ok: true });
const notFound = () => jsonResponse(404, { ok: false, error: "not_found" });
/** One body for missing, malformed and wrong signatures. */
const unauthorized = () =>
	jsonResponse(401, { ok: false, error: "invalid_signature" });
const tooLarge = () =>
	jsonResponse(413, { ok: false, error: "body_too_large" });
const verificationFailed = () =>
	jsonResponse(400, { ok: false, error: "verification_failed" });
const unavailable = () =>
	jsonResponse(503, { ok: false }, { "retry-after": "30" });

const errorName = (error: unknown): string =>
	error instanceof Error && ERROR_NAME.test(error.name)
		? error.name
		: "UnknownError";

const resolveRoute = (
	event: IngressEvent,
): {
	readonly method: "GET" | "POST";
	readonly source: WebhookSource;
} | null => {
	const method = event.requestContext?.http?.method?.toUpperCase();
	const path = event.rawPath;
	if (method !== "GET" && method !== "POST") return null;
	if (typeof path !== "string" || !Object.hasOwn(ROUTES, path)) return null;
	const source = ROUTES[path];
	return source ? { method, source } : null;
};

const readHeader = (event: IngressEvent, name: string): string | undefined => {
	const value = event.headers?.[name];
	return typeof value === "string" ? value : undefined;
};

/** Same precedence as the api: `x-hub-signature-256 ?? x-meta-signature`. */
const readSignature = (event: IngressEvent): string | undefined =>
	readHeader(event, SIGNATURE_HEADER) ??
	readHeader(event, FALLBACK_SIGNATURE_HEADER);

/** `URLSearchParams.get` semantics (first value, percent-decoded), as the api. */
const queryParams = (event: IngressEvent) =>
	new URLSearchParams(
		typeof event.rawQueryString === "string" ? event.rawQueryString : "",
	);

type DecodedBody =
	| { readonly ok: true; readonly bytes: Buffer }
	| { readonly ok: false; readonly bodyBytes?: number };

/**
 * The exact body bytes, or a rejection when they exceed the cap. Checked on the
 * encoded length first (nothing oversized is decoded or hashed) and again on
 * the decoded bytes.
 */
const decodeBody = (event: IngressEvent, maxBytes: number): DecodedBody => {
	const raw = typeof event.body === "string" ? event.body : "";
	if (event.isBase64Encoded === true) {
		// Canonical base64 of n bytes is 4·⌈n/3⌉ characters.
		if (raw.length > 4 * Math.ceil(maxBytes / 3)) return { ok: false };
		const bytes = Buffer.from(raw, "base64");
		return bytes.byteLength > maxBytes
			? { ok: false, bodyBytes: bytes.byteLength }
			: { ok: true, bytes };
	}
	// Each UTF-16 code unit is at least one UTF-8 byte.
	if (raw.length > maxBytes) return { ok: false };
	const size = Buffer.byteLength(raw, "utf8");
	if (size > maxBytes) return { ok: false, bodyBytes: size };
	return { ok: true, bytes: Buffer.from(raw, "utf8") };
};

/**
 * Id of the key whose app secret signed the body, or null. Every key is
 * verified (timingSafeEqual inside verifyMetaSignature), with no early exit.
 */
const matchSignature = (
	set: EdgeKeySet,
	body: Uint8Array,
	signature: string,
): string | null => {
	let matched: string | null = null;
	for (const key of set.keys) {
		const valid = verifyMetaSignature(body, signature, key.appSecret);
		if (valid && matched === null) matched = key.id;
	}
	return matched;
};

const digest = (value: string) =>
	createHash("sha256").update(value, "utf8").digest();

/** Constant time: equal-length SHA-256 digests, every key compared. */
const matchVerifyToken = (set: EdgeKeySet, token: string): string | null => {
	const provided = digest(token);
	let matched: string | null = null;
	for (const key of set.keys) {
		if (typeof key.verifyToken !== "string") continue;
		const equal = timingSafeEqual(provided, digest(key.verifyToken));
		if (equal && matched === null) matched = key.id;
	}
	return matched;
};

/** Match against the cached set; on a miss, one rate-limited reload (§9.6). */
const matchEdgeKey = async (
	keys: EdgeKeyCache,
	signal: AbortSignal,
	match: (set: EdgeKeySet) => string | null,
): Promise<string | null> => {
	const matched = match(await keys.get(signal));
	if (matched !== null) return matched;
	const reloaded = await keys.refreshIfStale(signal);
	return reloaded ? match(reloaded) : null;
};

const utf8 = new TextDecoder();

/**
 * Best-effort C3 phoneNumberId: the single phone_number_id of the delivery,
 * else null. The shared helper passes any truthy value through (api parity),
 * so the type and the schema bound are checked here.
 */
const readPhoneNumberId = (body: Uint8Array): string | null => {
	let payload: unknown;
	try {
		payload = JSON.parse(utf8.decode(body));
	} catch {
		return null;
	}
	const id: unknown = extractUnambiguousPhoneNumberId(payload);
	return typeof id === "string" &&
		id.length > 0 &&
		id.length <= MAX_PHONE_NUMBER_ID_LENGTH
		? id
		: null;
};

const deadlineSignal = (context: IngressContext | undefined): AbortSignal => {
	const remaining =
		typeof context?.getRemainingTimeInMillis === "function"
			? context.getRemainingTimeInMillis() - DEADLINE_MARGIN_MS
			: REQUEST_DEADLINE_MS;
	const budget = Number.isFinite(remaining)
		? Math.min(REQUEST_DEADLINE_MS, Math.max(MIN_DEADLINE_MS, remaining))
		: REQUEST_DEADLINE_MS;
	return AbortSignal.timeout(budget);
};

const createRuntime = (
	env: IngressEnv,
	clients: IngressClients,
	now: () => number,
): Runtime => {
	const config = readIngressConfig(env);
	return {
		config,
		rawStore: createRawWebhookStore({
			region: config.region,
			bucket: config.rawBucket,
			requestTimeoutMs: AWS_REQUEST_TIMEOUT_MS,
			client: clients.s3,
		}),
		sqs: createSqsTransport({
			region: config.region,
			requestTimeoutMs: AWS_REQUEST_TIMEOUT_MS,
			client: clients.sqs,
		}),
		keys: createEdgeKeyCache({
			ttlMs: config.edgeKeysTtlMs,
			now,
			load: (signal) =>
				fetchEdgeKeySet({
					region: config.region,
					secretId: config.edgeKeysSecretId,
					requestTimeoutMs: AWS_REQUEST_TIMEOUT_MS,
					client: clients.secretsManager,
					signal,
				}),
		}),
	};
};

type RequestScope = {
	readonly event: IngressEvent;
	readonly source: WebhookSource;
	readonly runtime: Runtime;
	readonly signal: AbortSignal;
	readonly now: () => number;
	readonly emit: Emit;
};

const handleDelivery = async ({
	event,
	source,
	runtime,
	signal,
	now,
	emit,
}: RequestScope): Promise<IngressResponse> => {
	const decoded = decodeBody(event, runtime.config.maxBodyBytes);
	if (!decoded.ok) {
		emit({
			event: QUEUE_LOG_EVENTS.ingressRejected,
			reason: "body_too_large",
			source,
			bodyBytes: decoded.bodyBytes,
		});
		return tooLarge();
	}
	const body = decoded.bytes;
	const sha256 = sha256Hex(body);
	const facts = {
		source,
		sha256: sha256.slice(0, SHA256_LOG_PREFIX),
		bodyBytes: body.byteLength,
	};

	const signature = readSignature(event);
	if (!signature) {
		emit({
			event: QUEUE_LOG_EVENTS.ingressRejected,
			reason: "missing_signature",
			...facts,
		});
		return unauthorized();
	}
	if (!isWellFormedMetaSignature(signature)) {
		emit({
			event: QUEUE_LOG_EVENTS.ingressRejected,
			reason: "malformed_signature",
			...facts,
		});
		return unauthorized();
	}

	let edgeKey: string | null;
	try {
		edgeKey = await matchEdgeKey(runtime.keys, signal, (set) =>
			matchSignature(set, body, signature),
		);
	} catch (error) {
		emit({
			event: QUEUE_LOG_EVENTS.ingressError,
			stage: "edge_keys",
			errorName: errorName(error),
			...facts,
		});
		return unavailable();
	}
	if (edgeKey === null) {
		emit({
			event: QUEUE_LOG_EVENTS.ingressRejected,
			reason: "bad_signature",
			...facts,
		});
		return unauthorized();
	}

	const receivedAtDate = new Date(now());
	const receivedAt = receivedAtDate.toISOString();
	let message: IngestMessage;
	let key: string;
	try {
		key = buildRawWebhookKey(sha256, receivedAtDate);
		message = ingestMessageSchema.parse({
			s3Key: key,
			sha256,
			receivedAt,
			phoneNumberId: readPhoneNumberId(body),
		});
	} catch (error) {
		emit({
			event: QUEUE_LOG_EVENTS.ingressError,
			stage: "message",
			errorName: errorName(error),
			...facts,
		});
		return unavailable();
	}

	const metadata: Record<string, string> = {
		[RAW_METADATA_KEYS.source]: source,
		[RAW_METADATA_KEYS.signature]: signature,
		[RAW_METADATA_KEYS.edgeKey]: edgeKey,
		[RAW_METADATA_KEYS.receivedAt]: receivedAt,
	};
	const workspaceHint = queryParams(event).get("w");
	if (workspaceHint && UUID.test(workspaceHint)) {
		metadata[RAW_METADATA_KEYS.workspaceHint] = workspaceHint;
	}

	// S3 first: a queue message never points at a missing object.
	try {
		await runtime.rawStore.put({ key, body, sha256, metadata, signal });
	} catch (error) {
		emit({
			event: QUEUE_LOG_EVENTS.ingressError,
			stage: "s3",
			errorName: errorName(error),
			...facts,
		});
		return unavailable();
	}
	try {
		await runtime.sqs.send(runtime.config.queueUrl, JSON.stringify(message), {
			signal,
		});
	} catch (error) {
		emit({
			event: QUEUE_LOG_EVENTS.ingressError,
			stage: "sqs",
			errorName: errorName(error),
			...facts,
		});
		return unavailable();
	}

	emit({ event: QUEUE_LOG_EVENTS.ingressAccepted, ...facts, edgeKey });
	return accepted();
};

const handleChallenge = async ({
	event,
	source,
	runtime,
	signal,
	emit,
}: RequestScope): Promise<IngressResponse> => {
	const params = queryParams(event);
	const token = params.get("hub.verify_token");
	const challenge = params.get("hub.challenge");
	if (
		params.get("hub.mode") !== "subscribe" ||
		!token ||
		!challenge ||
		!CHALLENGE.test(challenge)
	) {
		emit({
			event: QUEUE_LOG_EVENTS.ingressRejected,
			reason: "bad_challenge",
			source,
		});
		return verificationFailed();
	}

	let edgeKey: string | null;
	try {
		edgeKey = await matchEdgeKey(runtime.keys, signal, (set) =>
			matchVerifyToken(set, token),
		);
	} catch (error) {
		emit({
			event: QUEUE_LOG_EVENTS.ingressError,
			stage: "edge_keys",
			errorName: errorName(error),
			source,
		});
		return unavailable();
	}
	if (edgeKey === null) {
		emit({
			event: QUEUE_LOG_EVENTS.ingressRejected,
			reason: "bad_challenge",
			source,
		});
		return verificationFailed();
	}

	emit({ event: QUEUE_LOG_EVENTS.ingressChallenge, source, edgeKey });
	return {
		statusCode: 200,
		headers: { "content-type": "text/plain; charset=utf-8", ...BASE_HEADERS },
		body: challenge,
		isBase64Encoded: false,
	};
};

/**
 * Builds a handler. The environment is read and the AWS clients are created on
 * the first request that needs them, once per container.
 */
export const createIngressHandler = (deps: IngressDeps = {}) => {
	const env = deps.env ?? process.env;
	const now = deps.now ?? Date.now;
	const log = deps.log ?? ((line: string) => console.log(line));
	const clients = deps.clients ?? {};
	let runtime: Runtime | null = null;

	return async (
		event: IngressEvent,
		context?: IngressContext,
	): Promise<IngressResponse> => {
		const startedAt = now();
		const emit: Emit = (record) =>
			log(JSON.stringify({ ...record, latencyMs: now() - startedAt }));

		const route = resolveRoute(event ?? {});
		if (!route) {
			emit({ event: QUEUE_LOG_EVENTS.ingressRejected, reason: "bad_route" });
			return notFound();
		}

		try {
			runtime ??= createRuntime(env, clients, now);
		} catch (error) {
			emit({
				event: QUEUE_LOG_EVENTS.ingressError,
				stage: "config",
				errorName: errorName(error),
				source: route.source,
			});
			return unavailable();
		}

		const scope: RequestScope = {
			event,
			source: route.source,
			runtime,
			signal: deadlineSignal(context),
			now,
			emit,
		};
		return route.method === "POST"
			? handleDelivery(scope)
			: handleChallenge(scope);
	};
};

/** Lambda entry point: `handler.handler` (dist/handler.mjs). */
export const handler = createIngressHandler();
