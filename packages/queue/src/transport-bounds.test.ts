/**
 * Real AWS SDK clients against node:http on 127.0.0.1 (no network, no AWS).
 * Pins what one call can cost, `maxAttempts × requestTimeoutMs` + backoff,
 * and shows that `signal` is the hard deadline (review of #1637, blocker 1).
 *
 * The SDK client classes are the real ones. They are only wrapped to point
 * at the local endpoint, so every client here is built by the factory's own
 * config path (buildAwsClientConfig), exactly as in production.
 */
import { createHash } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { S3ClientConfig } from "@aws-sdk/client-s3";
import type { SecretsManagerClientConfig } from "@aws-sdk/client-secrets-manager";
import type { SQSClientConfig } from "@aws-sdk/client-sqs";
import {
	afterAll,
	afterEach,
	beforeAll,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import {
	buildAwsClientConfig,
	DEFAULT_AWS_MAX_ATTEMPTS,
	DEFAULT_AWS_REQUEST_TIMEOUT_MS,
} from "./aws-config";
import { createSecretsManagerClient, fetchEdgeKeySet } from "./edge-keys";
import { QueueConfigError } from "./errors";
import { buildRawWebhookKey } from "./messages";
import { sha256Hex } from "./meta";
import { createRawWebhookStore } from "./raw-store";
import { createSqsTransport, resolveQueueCredentials } from "./sqs";

const local = vi.hoisted(() => ({
	endpoint: "",
	stsClientConfigs: [] as unknown[],
}));

vi.mock("@aws-sdk/client-sqs", async (importOriginal) => {
	const real = await importOriginal<typeof import("@aws-sdk/client-sqs")>();
	class SQSClient extends real.SQSClient {
		constructor(config: SQSClientConfig) {
			super({
				...config,
				endpoint: local.endpoint,
				useQueueUrlAsEndpoint: false,
			});
		}
	}
	return { ...real, SQSClient };
});

vi.mock("@aws-sdk/client-s3", async (importOriginal) => {
	const real = await importOriginal<typeof import("@aws-sdk/client-s3")>();
	class S3Client extends real.S3Client {
		constructor(config: S3ClientConfig) {
			super({ ...config, endpoint: local.endpoint, forcePathStyle: true });
		}
	}
	return { ...real, S3Client };
});

vi.mock("@aws-sdk/client-secrets-manager", async (importOriginal) => {
	const real =
		await importOriginal<typeof import("@aws-sdk/client-secrets-manager")>();
	class SecretsManagerClient extends real.SecretsManagerClient {
		constructor(config: SecretsManagerClientConfig) {
			super({ ...config, endpoint: local.endpoint });
		}
	}
	return { ...real, SecretsManagerClient };
});

// The real Vercel provider and STS client; only the STS endpoint is local.
vi.mock("@vercel/oidc-aws-credentials-provider", async (importOriginal) => {
	const real =
		await importOriginal<
			typeof import("@vercel/oidc-aws-credentials-provider")
		>();
	return {
		awsCredentialsProvider: (
			init: Parameters<typeof real.awsCredentialsProvider>[0],
		) => {
			local.stsClientConfigs.push(init.clientConfig);
			return real.awsCredentialsProvider({
				...init,
				clientConfig: { ...init.clientConfig, endpoint: local.endpoint },
			});
		},
	};
});

const REGION = "eu-south-1";
const QUEUE = `https://sqs.${REGION}.amazonaws.com/123456789012/sb12-doorbell-realtime`;
const BUCKET = "sb12-webhook-raw-123456789012-eu-south-1";
const SECRET_ID = "sb12/ingress/meta-webhook";
const ROLE_ARN = "arn:aws:iam::123456789012:role/sb12-vercel-outbox";
// Dummy static credentials: the local server never checks signatures.
const credentials = {
	accessKeyId: "test-access-key-id",
	secretAccessKey: "test-secret-access-key",
};

type Reply = (res: http.ServerResponse, body: Buffer) => void;
let server: http.Server;
const seen: string[] = [];
/** Per operation, the replies in order; an operation without one stalls. */
let replies: Record<string, Reply[]> = {};

const operationOf = (req: http.IncomingMessage, body: Buffer): string => {
	const target = req.headers["x-amz-target"];
	if (typeof target === "string") return target.split(".").at(-1) ?? target;
	if (body.toString("utf8").includes("AssumeRoleWithWebIdentity")) {
		return "AssumeRoleWithWebIdentity";
	}
	return `S3 ${req.method}`;
};

const count = (operation: string) =>
	seen.filter((entry) => entry === operation).length;

beforeAll(async () => {
	server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on("data", (chunk: Buffer) => chunks.push(chunk));
		req.on("end", () => {
			const body = Buffer.concat(chunks);
			const operation = operationOf(req, body);
			seen.push(operation);
			replies[operation]?.shift()?.(res, body);
		});
	});
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	local.endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
	server.closeAllConnections();
	seen.length = 0;
	replies = {};
	local.stsClientConfigs.length = 0;
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

afterAll(async () => {
	server.closeAllConnections();
	await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** Settles `promise` and reports how long it took. */
const timed = async (promise: Promise<unknown>) => {
	const start = performance.now();
	const outcome = await promise.then(
		() => ({ name: "resolved" }),
		(error: unknown) => ({ name: (error as Error).name }),
	);
	return { ...outcome, ms: performance.now() - start };
};

const json = (status: number, payload: unknown, delayMs = 0): Reply => {
	return (res) => {
		setTimeout(() => {
			if (res.destroyed) return;
			res.writeHead(status, { "content-type": "application/x-amz-json-1.0" });
			res.end(JSON.stringify(payload));
		}, delayMs);
	};
};

const md5 = (text: string) => createHash("md5").update(text).digest("hex");

describe("buildAwsClientConfig", () => {
	it("emits maxAttempts (default 3, the SDK standard) next to the per-attempt timeout", () => {
		expect(DEFAULT_AWS_MAX_ATTEMPTS).toBe(3);
		expect(DEFAULT_AWS_REQUEST_TIMEOUT_MS).toBe(5000);
		expect(buildAwsClientConfig({ region: REGION })).toEqual({
			region: REGION,
			maxAttempts: 3,
			requestHandler: {
				connectionTimeout: 3000,
				requestTimeout: 5000,
				throwOnRequestTimeout: true,
			},
		});
		expect(
			buildAwsClientConfig({
				region: REGION,
				requestTimeoutMs: 1000,
				maxAttempts: 1,
			}),
		).toMatchObject({
			maxAttempts: 1,
			requestHandler: { requestTimeout: 1000 },
		});
		expect(
			buildAwsClientConfig({ region: REGION, maxAttempts: 5 }),
		).toMatchObject({ maxAttempts: 5 });
	});

	it.each([
		0,
		6,
		1.5,
		-1,
		Number.NaN,
		Number.POSITIVE_INFINITY,
		"2",
	])("rejects maxAttempts %s (whole number from 1 to 5)", (maxAttempts) => {
		expect(() =>
			buildAwsClientConfig({
				region: REGION,
				maxAttempts: maxAttempts as never,
			}),
		).toThrow(QueueConfigError);
		expect(() =>
			createSqsTransport({ region: REGION, maxAttempts: maxAttempts as never }),
		).toThrow(QueueConfigError);
	});
});

describe("SqsTransport.send on the real SQSClient", () => {
	it("maxAttempts 1: one request, TimeoutError within 1.5 × requestTimeoutMs", async () => {
		const transport = createSqsTransport({
			region: REGION,
			credentials,
			requestTimeoutMs: 1000,
			maxAttempts: 1,
		});
		const result = await timed(transport.send(QUEUE, "x"));
		expect(result.name).toBe("TimeoutError");
		expect(count("SendMessage")).toBe(1);
		expect(result.ms).toBeGreaterThanOrEqual(950);
		expect(result.ms).toBeLessThan(1500);
	}, 10_000);

	it("default: 3 attempts, so one call costs 3 × requestTimeoutMs + backoff", async () => {
		const transport = createSqsTransport({
			region: REGION,
			credentials,
			requestTimeoutMs: 300,
		});
		const result = await timed(transport.send(QUEUE, "x"));
		expect(result.name).toBe("TimeoutError");
		expect(count("SendMessage")).toBe(3);
		expect(result.ms).toBeGreaterThanOrEqual(3 * 300 - 50);
		expect(result.ms).toBeLessThan(3 * 300 + 1000);
	}, 10_000);

	it("signal is the hard deadline: it aborts across retries", async () => {
		const transport = createSqsTransport({
			region: REGION,
			credentials,
			requestTimeoutMs: 300,
		});
		const result = await timed(
			transport.send(QUEUE, "x", { signal: AbortSignal.timeout(500) }),
		);
		expect(result.name).toBe("AbortError");
		expect(count("SendMessage")).toBeGreaterThanOrEqual(2); // a retry was running
		expect(result.ms).toBeLessThan(500 + 400);
	}, 10_000);

	it("succeeds within the bound when SQS answers", async () => {
		replies.SendMessage = [
			(res, body) =>
				json(200, {
					MessageId: "m-1",
					MD5OfMessageBody: md5(JSON.parse(body.toString()).MessageBody),
				})(res, body),
		];
		const transport = createSqsTransport({
			region: REGION,
			credentials,
			requestTimeoutMs: 1000,
			maxAttempts: 1,
		});
		await expect(transport.send(QUEUE, "hello")).resolves.toEqual({
			messageId: "m-1",
		});
	}, 10_000);
});

describe("SqsTransport.receive on the real SQSClient", () => {
	it("applies the long-poll bound max(requestTimeoutMs, wait + 5 s) to every attempt", async () => {
		replies.ReceiveMessage = [
			json(500, { __type: "InternalError", message: "retry me" }),
			// 800 ms > requestTimeoutMs (300 ms) but < wait + 5 s (6 s).
			json(
				200,
				{
					Messages: [
						{
							MessageId: "m-1",
							ReceiptHandle: "rh-1",
							Body: "hello",
							MD5OfBody: md5("hello"),
							Attributes: { ApproximateReceiveCount: "2" },
						},
					],
				},
				800,
			),
		];
		const transport = createSqsTransport({
			region: REGION,
			credentials,
			requestTimeoutMs: 300,
			maxAttempts: 2,
		});
		const start = performance.now();
		const messages = await transport.receive(QUEUE, { waitSeconds: 1, max: 1 });
		expect(performance.now() - start).toBeGreaterThanOrEqual(750);
		expect(messages).toEqual([
			{
				messageId: "m-1",
				receiptHandle: "rh-1",
				body: "hello",
				receiveCount: 2,
			},
		]);
		expect(count("ReceiveMessage")).toBe(2);
	}, 10_000);
});

describe("RawWebhookStore.put on the real S3Client", () => {
	const body = Buffer.from('{"object":"whatsapp_business_account","entry":[]}');
	const sha256 = sha256Hex(body);
	const key = buildRawWebhookKey(sha256, new Date("2026-11-18T10:00:00Z"));
	const put = (options: { requestTimeoutMs: number; maxAttempts?: number }) =>
		createRawWebhookStore({
			region: REGION,
			bucket: BUCKET,
			credentials,
			...options,
		});

	it("maxAttempts 1: one PUT, TimeoutError within 1.5 × requestTimeoutMs", async () => {
		const store = put({ requestTimeoutMs: 1000, maxAttempts: 1 });
		const result = await timed(store.put({ key, body, sha256, metadata: {} }));
		expect(result.name).toBe("TimeoutError");
		expect(count("S3 PUT")).toBe(1);
		expect(result.ms).toBeGreaterThanOrEqual(950);
		expect(result.ms).toBeLessThan(1500);
	}, 10_000);

	it("default: 3 PUT attempts", async () => {
		const store = put({ requestTimeoutMs: 300 });
		const result = await timed(store.put({ key, body, sha256, metadata: {} }));
		expect(result.name).toBe("TimeoutError");
		expect(count("S3 PUT")).toBe(3);
		expect(result.ms).toBeGreaterThanOrEqual(3 * 300 - 50);
		expect(result.ms).toBeLessThan(3 * 300 + 1000);
	}, 10_000);

	it("signal aborts across retries", async () => {
		const store = put({ requestTimeoutMs: 300 });
		const result = await timed(
			store.put({
				key,
				body,
				sha256,
				metadata: {},
				signal: AbortSignal.timeout(500),
			}),
		);
		expect(result.name).toBe("AbortError");
		expect(count("S3 PUT")).toBeGreaterThanOrEqual(2);
		expect(result.ms).toBeLessThan(500 + 400);
	}, 10_000);
});

describe("edge key set on the real SecretsManagerClient", () => {
	it("fetchEdgeKeySet passes maxAttempts and requestTimeoutMs through", async () => {
		const result = await timed(
			fetchEdgeKeySet({
				region: REGION,
				secretId: SECRET_ID,
				credentials,
				requestTimeoutMs: 500,
				maxAttempts: 1,
			}),
		);
		expect(result.name).toBe("TimeoutError");
		expect(count("GetSecretValue")).toBe(1);
		expect(result.ms).toBeLessThan(500 + 500);
	}, 10_000);

	it("a long-lived client from createSecretsManagerClient keeps the bounds", async () => {
		const client = createSecretsManagerClient({
			region: REGION,
			credentials,
			requestTimeoutMs: 300,
			maxAttempts: 2,
		});
		const first = await timed(
			fetchEdgeKeySet({ region: REGION, secretId: SECRET_ID, client }),
		);
		expect(first.name).toBe("TimeoutError");
		expect(count("GetSecretValue")).toBe(2);
		expect(first.ms).toBeLessThan(2 * 300 + 700);
		replies.GetSecretValue = [
			json(200, {
				Name: SECRET_ID,
				SecretString: JSON.stringify({
					version: 1,
					keys: [{ id: "platform", appSecret: "test-app-secret-0123456789" }],
				}),
			}),
		];
		await expect(
			fetchEdgeKeySet({ region: REGION, secretId: SECRET_ID, client }),
		).resolves.toMatchObject({ version: 1, keys: [{ id: "platform" }] });
	}, 10_000);
});

describe("resolveQueueCredentials: the OIDC STS exchange is bounded", () => {
	/** An unsigned, unexpired JWT-shaped dummy: @vercel/oidc only reads `exp`. */
	const dummyOidcToken = () =>
		[
			{ alg: "none", typ: "JWT" },
			{ sub: "test", exp: Math.floor(Date.now() / 1000) + 3600 },
		]
			.map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
			.concat("test-signature")
			.join(".");

	it("validates the STS bounds when it builds the provider", () => {
		const provider = resolveQueueCredentials(
			{ VERCEL: "1", OUTBOX_DOORBELL_AWS_ROLE_ARN: ROLE_ARN },
			REGION,
		);
		expect(provider).toBeTypeOf("function");
		expect(() =>
			resolveQueueCredentials(
				{ VERCEL: "1", OUTBOX_DOORBELL_AWS_ROLE_ARN: ROLE_ARN },
				REGION,
				{ maxAttempts: 0 },
			),
		).toThrow(QueueConfigError);
	});

	it("a stalled STS costs maxAttempts × requestTimeoutMs, then fails closed", async () => {
		vi.stubEnv("VERCEL_OIDC_TOKEN", dummyOidcToken());
		vi.stubEnv("VERCEL_OIDC_TOKEN_FILE", "");
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const provider = resolveQueueCredentials(
			{ VERCEL: "1", OUTBOX_DOORBELL_AWS_ROLE_ARN: ROLE_ARN },
			REGION,
			{ requestTimeoutMs: 300, maxAttempts: 2 },
		);
		const result = await timed(provider?.() ?? Promise.resolve());
		expect(result.name).toBe("TimeoutError");
		expect(count("AssumeRoleWithWebIdentity")).toBe(2);
		expect(result.ms).toBeGreaterThanOrEqual(2 * 300 - 50);
		expect(result.ms).toBeLessThan(2 * 300 + 700);
		expect(local.stsClientConfigs).toEqual([
			{
				region: REGION,
				maxAttempts: 2,
				requestHandler: {
					connectionTimeout: 300,
					requestTimeout: 300,
					throwOnRequestTimeout: true,
				},
			},
		]);
		expect(log).toHaveBeenCalledTimes(1);
		expect(log.mock.calls[0]?.join(" ")).toContain("TimeoutError");
	}, 10_000);

	it("defaults: the STS client gets 3 attempts of 5000 ms (a 400 is not retried)", async () => {
		vi.stubEnv("VERCEL_OIDC_TOKEN", dummyOidcToken());
		vi.stubEnv("VERCEL_OIDC_TOKEN_FILE", "");
		vi.spyOn(console, "error").mockImplementation(() => {});
		replies.AssumeRoleWithWebIdentity = [
			(res) => {
				res.writeHead(400, { "content-type": "text/xml" });
				res.end(
					"<ErrorResponse><Error><Type>Sender</Type><Code>InvalidIdentityToken</Code><Message>test</Message></Error><RequestId>r</RequestId></ErrorResponse>",
				);
			},
		];
		const provider = resolveQueueCredentials(
			{ VERCEL: "1", OUTBOX_DOORBELL_AWS_ROLE_ARN: ROLE_ARN },
			REGION,
		);
		const result = await timed(provider?.() ?? Promise.resolve());
		expect(result.name).toBe("InvalidIdentityTokenException");
		expect(count("AssumeRoleWithWebIdentity")).toBe(1); // not retryable
		expect(local.stsClientConfigs).toEqual([
			{
				region: REGION,
				maxAttempts: 3,
				requestHandler: {
					connectionTimeout: 3000,
					requestTimeout: 5000,
					throwOnRequestTimeout: true,
				},
			},
		]);
	}, 10_000);
});
