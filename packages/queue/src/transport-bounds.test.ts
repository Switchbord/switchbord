/**
 * Real AWS SDK clients against node:http on 127.0.0.1 (no network, no AWS).
 * Pins what one call can cost, `maxAttempts × requestTimeoutMs` + backoff,
 * and shows that `signal` is the hard deadline (review of #1637, blocker 1).
 *
 * The SDK client classes are the real ones. They are only wrapped to point
 * at the local endpoint, so every client here is built by the factory's own
 * config path (buildAwsClientConfig), exactly as in production.
 *
 * The bounds are checked on a fake clock (useFakeClock), not the wall clock.
 * A busy CI runner can stretch a real 300 ms timeout past any elapsed-time
 * bound.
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
	vi.useRealTimers();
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

/**
 * A fake clock for every timer that bounds an SDK call. smithy's per-attempt
 * request timeout, the SDK retry backoff and the delayed replies below all
 * call the global `setTimeout`, so fake timers drive them. Only `setTimeout`
 * and `clearTimeout` are faked, so the sockets and the local server stay real.
 * Fake timers do not drive `AbortSignal.timeout`, so it goes through the faked
 * `setTimeout`, with the same `TimeoutError` reason as the real signal.
 */
const useFakeClock = () => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	// Backoff jitter is `Math.random() × base`: pin it to 0 (see RETRY_BACKOFF_MS).
	vi.spyOn(Math, "random").mockReturnValue(0);
	vi.spyOn(AbortSignal, "timeout").mockImplementation((ms: number) => {
		const controller = new AbortController();
		setTimeout(
			() =>
				controller.abort(
					new DOMException("The operation timed out.", "TimeoutError"),
				),
			ms,
		);
		return controller.signal;
	});
	let now = 0;
	return {
		/** Fake milliseconds since useFakeClock(). */
		get now() {
			return now;
		},
		async advance(ms: number) {
			now += ms;
			await vi.advanceTimersByTimeAsync(ms);
		},
	};
};
type FakeClock = ReturnType<typeof useFakeClock>;

/**
 * With jitter pinned to 0, the SDK waits `setTimeout(retry, 0)` between
 * attempts. The fake clock runs a 0 ms timer that is set while it ticks 1 ms
 * later (Node also clamps 0 ms to 1 ms).
 */
const RETRY_BACKOFF_MS = 1;

type Outcome = { settled: boolean; name?: string; value?: unknown };
/** Records how `promise` settles without awaiting it, so the clock can step. */
const track = (promise: Promise<unknown>): Outcome => {
	const outcome: Outcome = { settled: false };
	promise.then(
		(value) =>
			Object.assign(outcome, { settled: true, name: "resolved", value }),
		(error: unknown) =>
			Object.assign(outcome, { settled: true, name: (error as Error).name }),
	);
	return outcome;
};

/**
 * Lets real I/O run (sockets, the local server) until `done()` holds. Timers
 * due now still fire; the fake clock does not move.
 */
const until = async (done: () => boolean, what: string) => {
	const deadline = performance.now() + 3_000;
	while (!done()) {
		if (performance.now() > deadline) throw new Error(`still waiting: ${what}`);
		await vi.advanceTimersByTimeAsync(0);
	}
};

/**
 * Steps `clock` through `attempts` attempts the server never answers. Each
 * attempt reaches the server, is still pending 1 ms before `timeoutMs`, and
 * ends exactly at it; the next one starts after RETRY_BACKOFF_MS. Then waits
 * for the call to settle, unless `settles` is false.
 */
const stallThrough = async (
	clock: FakeClock,
	outcome: Outcome,
	operation: string,
	{
		attempts,
		timeoutMs,
		settles = true,
	}: { attempts: number; timeoutMs: number; settles?: boolean },
) => {
	for (let attempt = 1; attempt <= attempts; attempt++) {
		if (attempt > 1) await clock.advance(RETRY_BACKOFF_MS);
		await until(() => count(operation) >= attempt, `${operation} #${attempt}`);
		expect(count(operation)).toBe(attempt);
		await clock.advance(timeoutMs - 1);
		expect(outcome.settled).toBe(false);
		await clock.advance(1);
	}
	if (settles) await until(() => outcome.settled, "the call to settle");
};

/** What one call costs when every attempt stalls. */
const stalledCost = (attempts: number, timeoutMs: number) =>
	attempts * timeoutMs + (attempts - 1) * RETRY_BACKOFF_MS;

const errorName = (promise: Promise<unknown>) =>
	promise.then(
		() => "resolved",
		(error: unknown) => (error as Error).name,
	);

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
	it("maxAttempts 1: one request, TimeoutError at requestTimeoutMs", async () => {
		const clock = useFakeClock();
		const transport = createSqsTransport({
			region: REGION,
			credentials,
			requestTimeoutMs: 1000,
			maxAttempts: 1,
		});
		const outcome = track(transport.send(QUEUE, "x"));
		await stallThrough(clock, outcome, "SendMessage", {
			attempts: 1,
			timeoutMs: 1000,
		});
		expect(outcome.name).toBe("TimeoutError");
		expect(count("SendMessage")).toBe(1);
		expect(clock.now).toBe(1000);
	});

	it("default: 3 attempts, so one call costs 3 × requestTimeoutMs + backoff", async () => {
		const clock = useFakeClock();
		const transport = createSqsTransport({
			region: REGION,
			credentials,
			requestTimeoutMs: 300,
		});
		const outcome = track(transport.send(QUEUE, "x"));
		await stallThrough(clock, outcome, "SendMessage", {
			attempts: 3,
			timeoutMs: 300,
		});
		expect(outcome.name).toBe("TimeoutError");
		expect(count("SendMessage")).toBe(3);
		expect(clock.now).toBe(stalledCost(3, 300));
	});

	it("signal is the hard deadline: it aborts across retries", async () => {
		const clock = useFakeClock();
		const transport = createSqsTransport({
			region: REGION,
			credentials,
			requestTimeoutMs: 300,
		});
		const outcome = track(
			transport.send(QUEUE, "x", { signal: AbortSignal.timeout(500) }),
		);
		await stallThrough(clock, outcome, "SendMessage", {
			attempts: 1,
			timeoutMs: 300,
			settles: false,
		});
		// The retry is in flight when the 500 ms signal fires.
		await clock.advance(RETRY_BACKOFF_MS);
		await until(() => count("SendMessage") >= 2, "SendMessage #2");
		await clock.advance(500 - clock.now - 1);
		expect(outcome.settled).toBe(false);
		await clock.advance(1); // 500 ms: the signal aborts the retry in flight.
		// The SDK counts the abort (its cause is a TimeoutError) as transient
		// and waits one more backoff, but the aborted signal stops that attempt
		// before it is sent.
		await clock.advance(RETRY_BACKOFF_MS);
		await until(() => outcome.settled, "the call to settle");
		expect(outcome.name).toBe("AbortError");
		expect(count("SendMessage")).toBe(2);
		expect(clock.now).toBe(500 + RETRY_BACKOFF_MS);
	});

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
	});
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
		const clock = useFakeClock();
		const transport = createSqsTransport({
			region: REGION,
			credentials,
			requestTimeoutMs: 300,
			maxAttempts: 2,
		});
		const outcome = track(transport.receive(QUEUE, { waitSeconds: 1, max: 1 }));
		// Attempt 1 gets the 500 at once; attempt 2 follows after the backoff.
		await until(() => count("ReceiveMessage") >= 1, "ReceiveMessage #1");
		await clock.advance(RETRY_BACKOFF_MS);
		await until(() => count("ReceiveMessage") >= 2, "ReceiveMessage #2");
		// A 300 ms bound would have failed the call by now.
		await clock.advance(799);
		expect(outcome.settled).toBe(false);
		await clock.advance(1);
		await until(() => outcome.settled, "the call to settle");
		expect(outcome.name).toBe("resolved");
		const messages = outcome.value;
		expect(messages).toEqual([
			{
				messageId: "m-1",
				receiptHandle: "rh-1",
				body: "hello",
				receiveCount: 2,
			},
		]);
		expect(count("ReceiveMessage")).toBe(2);
	});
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

	it("maxAttempts 1: one PUT, TimeoutError at requestTimeoutMs", async () => {
		const clock = useFakeClock();
		const store = put({ requestTimeoutMs: 1000, maxAttempts: 1 });
		const outcome = track(store.put({ key, body, sha256, metadata: {} }));
		await stallThrough(clock, outcome, "S3 PUT", {
			attempts: 1,
			timeoutMs: 1000,
		});
		expect(outcome.name).toBe("TimeoutError");
		expect(count("S3 PUT")).toBe(1);
		expect(clock.now).toBe(1000);
	});

	it("default: 3 PUT attempts", async () => {
		const clock = useFakeClock();
		const store = put({ requestTimeoutMs: 300 });
		const outcome = track(store.put({ key, body, sha256, metadata: {} }));
		await stallThrough(clock, outcome, "S3 PUT", {
			attempts: 3,
			timeoutMs: 300,
		});
		expect(outcome.name).toBe("TimeoutError");
		expect(count("S3 PUT")).toBe(3);
		expect(clock.now).toBe(stalledCost(3, 300));
	});

	it("signal aborts across retries", async () => {
		const clock = useFakeClock();
		const store = put({ requestTimeoutMs: 300 });
		const outcome = track(
			store.put({
				key,
				body,
				sha256,
				metadata: {},
				signal: AbortSignal.timeout(500),
			}),
		);
		await stallThrough(clock, outcome, "S3 PUT", {
			attempts: 1,
			timeoutMs: 300,
			settles: false,
		});
		await clock.advance(RETRY_BACKOFF_MS);
		await until(() => count("S3 PUT") >= 2, "S3 PUT #2");
		await clock.advance(500 - clock.now - 1);
		expect(outcome.settled).toBe(false);
		await clock.advance(1); // 500 ms: the signal aborts the retry in flight.
		// The SDK counts the abort (its cause is a TimeoutError) as transient
		// and waits one more backoff, but the aborted signal stops that attempt
		// before it is sent.
		await clock.advance(RETRY_BACKOFF_MS);
		await until(() => outcome.settled, "the call to settle");
		expect(outcome.name).toBe("AbortError");
		expect(count("S3 PUT")).toBe(2);
		expect(clock.now).toBe(500 + RETRY_BACKOFF_MS);
	});
});

describe("edge key set on the real SecretsManagerClient", () => {
	it("fetchEdgeKeySet passes maxAttempts and requestTimeoutMs through", async () => {
		const clock = useFakeClock();
		const outcome = track(
			fetchEdgeKeySet({
				region: REGION,
				secretId: SECRET_ID,
				credentials,
				requestTimeoutMs: 500,
				maxAttempts: 1,
			}),
		);
		await stallThrough(clock, outcome, "GetSecretValue", {
			attempts: 1,
			timeoutMs: 500,
		});
		expect(outcome.name).toBe("TimeoutError");
		expect(count("GetSecretValue")).toBe(1);
		expect(clock.now).toBe(500);
	});

	it("a long-lived client from createSecretsManagerClient keeps the bounds", async () => {
		const clock = useFakeClock();
		const client = createSecretsManagerClient({
			region: REGION,
			credentials,
			requestTimeoutMs: 300,
			maxAttempts: 2,
		});
		const first = track(
			fetchEdgeKeySet({ region: REGION, secretId: SECRET_ID, client }),
		);
		await stallThrough(clock, first, "GetSecretValue", {
			attempts: 2,
			timeoutMs: 300,
		});
		expect(first.name).toBe("TimeoutError");
		expect(count("GetSecretValue")).toBe(2);
		expect(clock.now).toBe(stalledCost(2, 300));
		replies.GetSecretValue = [
			json(200, {
				Name: SECRET_ID,
				SecretString: JSON.stringify({
					version: 1,
					keys: [{ id: "platform", appSecret: "test-app-secret-0123456789" }],
				}),
			}),
		];
		const second = track(
			fetchEdgeKeySet({ region: REGION, secretId: SECRET_ID, client }),
		);
		await until(() => second.settled, "the second call to settle");
		expect(second.name).toBe("resolved");
		expect(second.value).toMatchObject({
			version: 1,
			keys: [{ id: "platform" }],
		});
		expect(clock.now).toBe(stalledCost(2, 300)); // answered without a timeout
	});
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
		const clock = useFakeClock();
		const provider = resolveQueueCredentials(
			{ VERCEL: "1", OUTBOX_DOORBELL_AWS_ROLE_ARN: ROLE_ARN },
			REGION,
			{ requestTimeoutMs: 300, maxAttempts: 2 },
		);
		const outcome = track(provider?.() ?? Promise.resolve());
		await stallThrough(clock, outcome, "AssumeRoleWithWebIdentity", {
			attempts: 2,
			timeoutMs: 300,
		});
		expect(outcome.name).toBe("TimeoutError");
		expect(count("AssumeRoleWithWebIdentity")).toBe(2);
		expect(clock.now).toBe(stalledCost(2, 300));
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
	});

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
		expect(await errorName(provider?.() ?? Promise.resolve())).toBe(
			"InvalidIdentityTokenException",
		);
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
	});
});
