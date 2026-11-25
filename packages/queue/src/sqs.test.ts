import {
	DeleteMessageBatchCommand,
	ReceiveMessageCommand,
	SendMessageCommand,
} from "@aws-sdk/client-sqs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildAwsClientConfig } from "./aws-config";
import { QueueConfigError } from "./index";
import {
	createSqsTransport,
	OUTBOX_ROLE_SESSION_NAME,
	resolveQueueCredentials,
	type SqsClientLike,
} from "./sqs";

// The Vercel package is mocked: no token, no STS call. Dummy values only.
const { awsCredentialsProvider, assumeRole } = vi.hoisted(() => ({
	awsCredentialsProvider: vi.fn(),
	assumeRole: vi.fn(),
}));
vi.mock("@vercel/oidc-aws-credentials-provider", () => ({
	awsCredentialsProvider,
}));

const QUEUE =
	"https://sqs.eu-south-1.amazonaws.com/123456789012/sb12-doorbell-realtime";
const ROLE_ARN = "arn:aws:iam::123456789012:role/sb12-vercel-outbox";

type Recorded = { command: unknown; options: unknown };

const fakeClient = (respond: (command: unknown) => unknown = () => ({})) => {
	const calls: Recorded[] = [];
	const client: SqsClientLike = {
		send: async (command, options) => {
			calls.push({ command, options });
			return respond(command);
		},
	};
	return { client, calls };
};

beforeEach(() => {
	assumeRole.mockResolvedValue({
		accessKeyId: "test-oidc-access-key",
		secretAccessKey: "test-oidc-secret-value",
		sessionToken: "test-oidc-session-token",
		expiration: new Date(Date.now() + 3_600_000),
	});
	awsCredentialsProvider.mockImplementation(() => assumeRole);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.clearAllMocks();
	vi.restoreAllMocks();
});

describe("createSqsTransport", () => {
	it("requires a valid region (the queue's, never AWS_REGION)", () => {
		for (const region of ["", "EU-SOUTH-1", "eu_south_1", undefined]) {
			expect(() => createSqsTransport({ region: region as never })).toThrow(
				QueueConfigError,
			);
		}
	});

	it("builds the SDK client in the given region with a hard request timeout", () => {
		vi.stubEnv("AWS_REGION", "eu-west-1");
		const config = buildAwsClientConfig({
			region: "eu-south-1",
			requestTimeoutMs: 1000,
		});
		expect(config.region).toBe("eu-south-1");
		expect(config.credentials).toBeUndefined();
		expect(config.requestHandler).toMatchObject({
			requestTimeout: 1000,
			throwOnRequestTimeout: true,
		});
		expect(() =>
			buildAwsClientConfig({ region: "eu-south-1", requestTimeoutMs: 0 }),
		).toThrow(QueueConfigError);
		// No injected client: the real SDK client is constructed without any call.
		expect(() => createSqsTransport({ region: "eu-south-1" })).not.toThrow();
	});

	describe("send", () => {
		it("sends the body to the queue URL, DelaySeconds only when given", async () => {
			const { client, calls } = fakeClient(() => ({ MessageId: "m-1" }));
			const transport = createSqsTransport({ region: "eu-south-1", client });
			const signal = new AbortController().signal;
			await expect(transport.send(QUEUE, '{"a":1}')).resolves.toEqual({
				messageId: "m-1",
			});
			await transport.send(QUEUE, '{"a":2}', { delaySeconds: 900, signal });
			const [first, second] = calls;
			expect(first?.command).toBeInstanceOf(SendMessageCommand);
			expect((first?.command as SendMessageCommand).input).toEqual({
				QueueUrl: QUEUE,
				MessageBody: '{"a":1}',
			});
			expect((second?.command as SendMessageCommand).input).toEqual({
				QueueUrl: QUEUE,
				MessageBody: '{"a":2}',
				DelaySeconds: 900,
			});
			expect(second?.options).toMatchObject({ abortSignal: signal });
		});

		it.each([
			["delay above 900 s", QUEUE, "{}", { delaySeconds: 901 }, RangeError],
			["negative delay", QUEUE, "{}", { delaySeconds: -1 }, RangeError],
			["fractional delay", QUEUE, "{}", { delaySeconds: 1.5 }, RangeError],
			["empty body", QUEUE, "", {}, RangeError],
			["body over 256 KiB", QUEUE, "x".repeat(262_145), {}, RangeError],
			[
				"queue in another region",
				"https://sqs.eu-west-1.amazonaws.com/123456789012/sb12-doorbell-realtime",
				"{}",
				{},
				QueueConfigError,
			],
			[
				"malformed queue URL",
				"https://example.com/q",
				"{}",
				{},
				QueueConfigError,
			],
		])("rejects %s without calling SQS", async (_l, url, body, options, error) => {
			const { client, calls } = fakeClient();
			const transport = createSqsTransport({ region: "eu-south-1", client });
			await expect(transport.send(url, body, options)).rejects.toThrow(error);
			expect(calls).toHaveLength(0);
		});

		it("propagates SDK errors and aborts", async () => {
			const controller = new AbortController();
			const { client } = fakeClient(() => {
				throw Object.assign(new Error("Request aborted"), {
					name: "AbortError",
				});
			});
			const transport = createSqsTransport({ region: "eu-south-1", client });
			controller.abort();
			await expect(
				transport.send(QUEUE, "{}", { signal: controller.signal }),
			).rejects.toMatchObject({ name: "AbortError" });
		});
	});

	describe("receive", () => {
		it("long-polls with a request timeout longer than the wait and maps messages", async () => {
			const { client, calls } = fakeClient(() => ({
				Messages: [
					{
						MessageId: "m-1",
						ReceiptHandle: "rh-1",
						Body: '{"x":1}',
						Attributes: { ApproximateReceiveCount: "3" },
					},
					{ MessageId: "m-2", ReceiptHandle: "rh-2", Body: "{}" },
					{ MessageId: "m-3", Body: "no receipt handle: cannot be deleted" },
				],
			}));
			const transport = createSqsTransport({
				region: "eu-south-1",
				requestTimeoutMs: 1000,
				client,
			});
			const signal = new AbortController().signal;
			const messages = await transport.receive(QUEUE, {
				waitSeconds: 20,
				max: 10,
				visibilityTimeout: 30,
				signal,
			});
			expect(messages).toEqual([
				{
					messageId: "m-1",
					receiptHandle: "rh-1",
					body: '{"x":1}',
					receiveCount: 3,
				},
				{
					messageId: "m-2",
					receiptHandle: "rh-2",
					body: "{}",
					receiveCount: 1,
				},
			]);
			const [call] = calls;
			expect(call?.command).toBeInstanceOf(ReceiveMessageCommand);
			expect((call?.command as ReceiveMessageCommand).input).toEqual({
				QueueUrl: QUEUE,
				MaxNumberOfMessages: 10,
				WaitTimeSeconds: 20,
				VisibilityTimeout: 30,
				MessageSystemAttributeNames: ["ApproximateReceiveCount"],
			});
			const options = call?.options as {
				requestTimeout: number;
				abortSignal: AbortSignal;
			};
			expect(options.abortSignal).toBe(signal);
			expect(options.requestTimeout).toBeGreaterThan(20_000);
		});

		it("keeps a longer configured timeout and returns [] for an empty poll", async () => {
			const { client, calls } = fakeClient(() => ({}));
			const transport = createSqsTransport({
				region: "eu-south-1",
				requestTimeoutMs: 60_000,
				client,
			});
			await expect(
				transport.receive(QUEUE, { waitSeconds: 0, max: 1 }),
			).resolves.toEqual([]);
			expect(
				(calls[0]?.options as { requestTimeout: number }).requestTimeout,
			).toBe(60_000);
			expect(
				(calls[0]?.command as ReceiveMessageCommand).input,
			).not.toHaveProperty("VisibilityTimeout");
		});

		it.each([
			[{ waitSeconds: 21, max: 1 }],
			[{ waitSeconds: -1, max: 1 }],
			[{ waitSeconds: 20, max: 0 }],
			[{ waitSeconds: 20, max: 11 }],
			[{ waitSeconds: 20, max: 1, visibilityTimeout: -1 }],
			[{ waitSeconds: 20, max: 1, visibilityTimeout: 43_201 }],
		])("rejects out-of-range options %j", async (options) => {
			const { client, calls } = fakeClient();
			const transport = createSqsTransport({ region: "eu-south-1", client });
			await expect(transport.receive(QUEUE, options)).rejects.toThrow(
				RangeError,
			);
			expect(calls).toHaveLength(0);
		});

		it("passes an abort through to the pending long poll", async () => {
			const client: SqsClientLike = {
				send: (_command, options) =>
					new Promise((_resolve, reject) => {
						options?.abortSignal?.addEventListener("abort", () =>
							reject(
								Object.assign(new Error("aborted"), { name: "AbortError" }),
							),
						);
					}),
			};
			const transport = createSqsTransport({ region: "eu-south-1", client });
			const controller = new AbortController();
			const pending = transport.receive(QUEUE, {
				waitSeconds: 20,
				max: 10,
				signal: controller.signal,
			});
			controller.abort();
			await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		});
	});

	describe("deleteBatch", () => {
		it("does nothing for an empty batch", async () => {
			const { client, calls } = fakeClient();
			const transport = createSqsTransport({ region: "eu-south-1", client });
			await expect(transport.deleteBatch(QUEUE, [])).resolves.toEqual({
				failed: [],
			});
			expect(calls).toHaveLength(0);
		});

		it("deletes in batches of 10 and reports the receipt handles that failed", async () => {
			const { client, calls } = fakeClient((command) => {
				const entries =
					(command as DeleteMessageBatchCommand).input.Entries ?? [];
				return {
					Successful: entries
						.filter((e) => e.Id !== "1")
						.map((e) => ({ Id: e.Id })),
					Failed: entries
						.filter((e) => e.Id === "1")
						.map((e) => ({
							Id: e.Id,
							Code: "ReceiptHandleIsInvalid",
							SenderFault: true,
						})),
				};
			});
			const transport = createSqsTransport({ region: "eu-south-1", client });
			const handles = Array.from({ length: 23 }, (_, i) => `rh-${i}`);
			const result = await transport.deleteBatch(QUEUE, handles);
			expect(calls).toHaveLength(3);
			for (const call of calls) {
				expect(call.command).toBeInstanceOf(DeleteMessageBatchCommand);
			}
			const firstInput = (calls[0]?.command as DeleteMessageBatchCommand).input;
			expect(firstInput.QueueUrl).toBe(QUEUE);
			expect(firstInput.Entries?.[0]).toEqual({
				Id: "0",
				ReceiptHandle: "rh-0",
			});
			expect(
				calls.map(
					(c) => (c.command as DeleteMessageBatchCommand).input.Entries?.length,
				),
			).toEqual([10, 10, 3]);
			expect(result).toEqual({ failed: ["rh-1", "rh-11", "rh-21"] });
		});

		it("throws request-level errors and rejects invalid handles", async () => {
			const { client } = fakeClient(() => {
				throw Object.assign(new Error("denied"), { name: "AccessDenied" });
			});
			const transport = createSqsTransport({ region: "eu-south-1", client });
			await expect(
				transport.deleteBatch(QUEUE, ["rh-1"]),
			).rejects.toMatchObject({
				name: "AccessDenied",
			});
			await expect(transport.deleteBatch(QUEUE, [""])).rejects.toThrow(
				RangeError,
			);
		});
	});
});

describe("resolveQueueCredentials", () => {
	it("returns undefined outside Vercel, even with a role ARN (ECS task role / Lambda role)", () => {
		for (const VERCEL of [undefined, "", "0", "true", "yes"]) {
			expect(
				resolveQueueCredentials(
					{ VERCEL, OUTBOX_DOORBELL_AWS_ROLE_ARN: ROLE_ARN },
					"eu-south-1",
				),
			).toBeUndefined();
		}
		expect(awsCredentialsProvider).not.toHaveBeenCalled();
	});

	it("returns undefined on Vercel without a role ARN", () => {
		for (const arn of [undefined, null, "", "   "]) {
			expect(
				resolveQueueCredentials(
					{ VERCEL: "1", OUTBOX_DOORBELL_AWS_ROLE_ARN: arn },
					"eu-south-1",
				),
			).toBeUndefined();
		}
	});

	it.each([
		"not-an-arn",
		"arn:aws:iam::12345:role/sb12-vercel-outbox",
		"arn:aws:iam::123456789012:user/someone",
		"arn:aws:sts::123456789012:assumed-role/x/y",
	])("throws a config error for an invalid role ARN (%s) without echoing it", (arn) => {
		try {
			resolveQueueCredentials(
				{ VERCEL: "1", OUTBOX_DOORBELL_AWS_ROLE_ARN: arn },
				"eu-south-1",
			);
			expect.unreachable();
		} catch (error) {
			expect(error).toBeInstanceOf(QueueConfigError);
			expect((error as Error).message).toContain(
				"OUTBOX_DOORBELL_AWS_ROLE_ARN",
			);
			expect((error as Error).message).not.toContain(arn);
		}
	});

	it("uses the Vercel OIDC role with STS in the queue region (never AWS_REGION)", async () => {
		vi.stubEnv("AWS_REGION", "eu-west-1");
		const provider = resolveQueueCredentials(
			{ VERCEL: "1", OUTBOX_DOORBELL_AWS_ROLE_ARN: ` ${ROLE_ARN} ` },
			"eu-south-1",
		);
		expect(provider).toBeTypeOf("function");
		expect(awsCredentialsProvider).not.toHaveBeenCalled(); // lazy
		const credentials = await provider?.();
		expect(credentials).toMatchObject({ accessKeyId: "test-oidc-access-key" });
		expect(awsCredentialsProvider).toHaveBeenCalledWith({
			roleArn: ROLE_ARN,
			roleSessionName: OUTBOX_ROLE_SESSION_NAME,
			durationSeconds: 3600,
			// Bounded like the queue clients (defaults 5000 ms × 3 attempts).
			clientConfig: {
				region: "eu-south-1",
				maxAttempts: 3,
				requestHandler: {
					connectionTimeout: 3000,
					requestTimeout: 5000,
					throwOnRequestTimeout: true,
				},
			},
		});
		expect(OUTBOX_ROLE_SESSION_NAME).toBe("sb12-vercel-outbox");
	});

	it("logs name + message only and rethrows when the role session fails", async () => {
		const failure = Object.assign(new Error("OIDC token missing"), {
			name: "OidcTokenError",
			token: "test-should-not-be-logged",
		});
		assumeRole.mockRejectedValueOnce(failure);
		const log = vi.spyOn(console, "error").mockImplementation(() => {});
		const provider = resolveQueueCredentials(
			{ VERCEL: "1", OUTBOX_DOORBELL_AWS_ROLE_ARN: ROLE_ARN },
			"eu-south-1",
		);
		await expect(provider?.()).rejects.toBe(failure);
		expect(log).toHaveBeenCalledTimes(1);
		const logged = log.mock.calls[0]?.join(" ") ?? "";
		expect(logged).toContain("OidcTokenError: OIDC token missing");
		expect(logged).not.toContain("test-should-not-be-logged");
	});

	it("rejects an invalid region", () => {
		expect(() =>
			resolveQueueCredentials(
				{ VERCEL: "1", OUTBOX_DOORBELL_AWS_ROLE_ARN: ROLE_ARN },
				"",
			),
		).toThrow(QueueConfigError);
	});
});
