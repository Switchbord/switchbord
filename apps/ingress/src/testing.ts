/**
 * Test fixtures for the ingress Lambda (not bundled: only *.test.ts import it).
 *
 * Every secret, verify token and id is generated per test run, payloads are
 * synthetic (fictional +1 555 01xx numbers, random phone_number_ids) and all
 * AWS clients are in-memory fakes: no network, no cloud call.
 */
import { createHmac, randomBytes, randomInt, randomUUID } from "node:crypto";
import type { SecretsManagerClientLike } from "@repo/queue/edge-keys";
import type { S3ClientLike } from "@repo/queue/raw-store";
import type { SqsClientLike } from "@repo/queue/sqs";
import { vi } from "vitest";
import {
	createIngressHandler,
	type IngressEvent,
	type IngressResponse,
} from "./handler";

export const TEST_QUEUE_URL =
	"https://sqs.eu-south-1.amazonaws.com/000000000000/sb12-ingest-test";
export const TEST_BUCKET = "sb12-webhook-raw-test";
export const TEST_SECRET_ID =
	"arn:aws:secretsmanager:eu-south-1:000000000000:secret:sb12/ingress/meta-webhook-Ab12Cd";

export const BASE_ENV: Readonly<Record<string, string>> = Object.freeze({
	INGEST_RAW_BUCKET: TEST_BUCKET,
	INGEST_QUEUE_URL: TEST_QUEUE_URL,
	INGRESS_EDGE_KEYS_SECRET_ARN: TEST_SECRET_ID,
});

export type TestKey = {
	readonly id: string;
	readonly appSecret: string;
	readonly verifyToken: string;
};
export type TestKeySet = { readonly version: 1; readonly keys: TestKey[] };

export const randomSecret = () => randomBytes(24).toString("hex");

export const makeKey = (id = `ws:${randomUUID()}`): TestKey => ({
	id,
	appSecret: randomSecret(),
	verifyToken: randomBytes(18).toString("base64url"),
});

/** Key 0 is the platform app, the others BYO tenant apps. */
export const makeKeySet = (count: number): TestKeySet => ({
	version: 1,
	keys: Array.from({ length: count }, (_, index) =>
		makeKey(index === 0 ? "platform" : undefined),
	),
});

export const signBody = (body: string | Uint8Array, secret: string) =>
	`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

/** A Meta-shaped (15-digit) phone_number_id, generated. */
export const fakePhoneNumberId = () =>
	`1${String(randomInt(0, 1e9)).padStart(9, "0")}${String(randomInt(0, 1e5)).padStart(5, "0")}`;

/** Synthetic WhatsApp Cloud API delivery: one entry per phone_number_id. */
export const metaPayload = (
	phoneNumberIds: readonly unknown[] = [fakePhoneNumberId()],
) => ({
	object: "whatsapp_business_account",
	entry: phoneNumberIds.map((phoneNumberId, index) => ({
		id: `10${String(randomInt(0, 1e9)).padStart(13, "0")}`,
		changes: [
			{
				field: "messages",
				value: {
					messaging_product: "whatsapp",
					metadata: {
						display_phone_number: `1555010${index}`,
						phone_number_id: phoneNumberId,
					},
					contacts: [
						{ profile: { name: "Test Contact" }, wa_id: `155501${40 + index}` },
					],
					messages: [
						{
							from: `155501${40 + index}`,
							id: `wamid.${randomUUID()}`,
							timestamp: "1763460000",
							type: "text",
							text: { body: `synthetic ${randomUUID()}` },
						},
					],
				},
			},
		],
	})),
});

export const metaBody = (phoneNumberIds?: readonly unknown[]) =>
	JSON.stringify(metaPayload(phoneNumberIds));

export type RecordedCall = {
	readonly command: string;
	readonly input: Record<string, unknown>;
	readonly options: { readonly abortSignal?: AbortSignal } | undefined;
};

type CommandLike = {
	readonly constructor: { readonly name: string };
	readonly input: unknown;
};

const record = (command: CommandLike, options: unknown): RecordedCall => ({
	command: command.constructor.name,
	input: command.input as Record<string, unknown>,
	options: options as RecordedCall["options"],
});

/** Error shaped like an SDK service error; the message is a canary that must never be logged. */
export const awsError = (name: string, message: string) =>
	Object.assign(new Error(message), { name });

export type FakeAwsState = {
	secretString: string | undefined;
	secretsError: Error | undefined;
	s3Error: Error | undefined;
	sqsError: Error | undefined;
	/** When set, S3 never answers; the call settles only when its abortSignal fires. */
	s3Hang: boolean;
	secretsCalls: number;
	readonly s3Puts: RecordedCall[];
	readonly sqsSends: RecordedCall[];
	/** Service order of every call: "secrets" | "s3" | "sqs". */
	readonly sequence: string[];
};

export const createFakeAws = (keySet: unknown) => {
	const state: FakeAwsState = {
		secretString: JSON.stringify(keySet),
		secretsError: undefined,
		s3Error: undefined,
		sqsError: undefined,
		s3Hang: false,
		secretsCalls: 0,
		s3Puts: [],
		sqsSends: [],
		sequence: [],
	};
	const secretsManager: SecretsManagerClientLike = {
		async send(command) {
			state.secretsCalls += 1;
			state.sequence.push("secrets");
			expectCommand(command as CommandLike, "GetSecretValueCommand");
			if (state.secretsError) throw state.secretsError;
			return state.secretString === undefined
				? {}
				: { SecretString: state.secretString };
		},
	};
	const s3: S3ClientLike = {
		async send(command, options) {
			state.sequence.push("s3");
			expectCommand(command as CommandLike, "PutObjectCommand");
			if (state.s3Hang) {
				await new Promise((_, reject) => {
					options?.abortSignal?.addEventListener("abort", () =>
						reject(awsError("AbortError", "Request aborted")),
					);
				});
			}
			if (state.s3Error) throw state.s3Error;
			state.s3Puts.push(record(command as CommandLike, options));
			return { ETag: '"fake"' };
		},
	};
	const sqs: SqsClientLike = {
		async send(command, options) {
			state.sequence.push("sqs");
			expectCommand(command as CommandLike, "SendMessageCommand");
			if (state.sqsError) throw state.sqsError;
			state.sqsSends.push(record(command as CommandLike, options));
			return { MessageId: randomUUID() };
		},
	};
	return {
		state,
		clients: { secretsManager, s3, sqs },
		setKeySet(next: unknown) {
			state.secretString = JSON.stringify(next);
		},
	};
};

const expectCommand = (command: CommandLike, name: string) => {
	if (command.constructor.name !== name) {
		throw new Error(`unexpected AWS command ${command.constructor.name}`);
	}
};

export const createClock = (iso = "2026-11-18T10:00:00.000Z") => {
	let now = Date.parse(iso);
	return {
		now: () => now,
		advance(ms: number) {
			now += ms;
		},
	};
};

export type PostOptions = {
	readonly path?: string;
	readonly method?: string;
	readonly body?: string | Uint8Array;
	/** Sent as x-hub-signature-256 unless undefined. */
	readonly signature?: string;
	readonly headers?: Readonly<Record<string, string>>;
	readonly base64?: boolean;
	readonly query?: string;
};

/** API Gateway HTTP API payload 2.0 event (header names lower-cased). */
export const postEvent = ({
	path = "/webhooks/meta",
	method = "POST",
	body = "",
	signature,
	headers = {},
	base64 = false,
	query = "",
}: PostOptions = {}): IngressEvent => {
	const bytes = typeof body === "string" ? Buffer.from(body, "utf8") : body;
	return {
		version: "2.0",
		routeKey: `${method} ${path}`,
		rawPath: path,
		rawQueryString: query,
		headers: {
			"content-type": "application/json",
			"user-agent": "facebookexternalua",
			...(signature === undefined ? {} : { "x-hub-signature-256": signature }),
			...headers,
		},
		requestContext: { http: { method, path } },
		body: base64
			? Buffer.from(bytes).toString("base64")
			: typeof body === "string"
				? body
				: Buffer.from(bytes).toString("utf8"),
		isBase64Encoded: base64,
	};
};

export const getEvent = (
	query: string,
	path = "/webhooks/meta",
): IngressEvent => ({
	version: "2.0",
	routeKey: `GET ${path}`,
	rawPath: path,
	rawQueryString: query,
	headers: { "user-agent": "facebookplatform/1.0" },
	requestContext: { http: { method: "GET", path } },
	isBase64Encoded: false,
});

export const verifyQuery = (params: Record<string, string>) =>
	new URLSearchParams(params).toString();

export type SetupOptions = {
	readonly keys?: number;
	readonly keySet?: TestKeySet;
	readonly env?: Readonly<Record<string, string | undefined>>;
};

/** A handler wired to fakes and a manual clock, as one Lambda container. */
export const setupIngress = ({ keys = 3, keySet, env }: SetupOptions = {}) => {
	const set = keySet ?? makeKeySet(keys);
	const aws = createFakeAws(set);
	const clock = createClock();
	const handlerEnv = { ...BASE_ENV, ...env };
	const handler = createIngressHandler({
		env: handlerEnv,
		now: clock.now,
		clients: aws.clients,
	});
	return { handler, keySet: set, aws, clock, env: handlerEnv };
};

/** Captures console.log (the handler's only log sink). */
export const captureLogs = () => {
	const spy = vi.spyOn(console, "log").mockImplementation(() => undefined);
	const lines = () => spy.mock.calls.map((call) => String(call[0]));
	return {
		spy,
		lines,
		events: () => lines().map((line) => JSON.parse(line) as LogRecord),
		last: () => {
			const all = lines();
			return JSON.parse(all[all.length - 1] ?? "null") as LogRecord;
		},
	};
};

export type LogRecord = Record<string, unknown> & {
	readonly event: string;
	readonly reason?: string;
};

export const responseJson = (response: IngressResponse) =>
	JSON.parse(response.body) as Record<string, unknown>;
