/**
 * Ingress Lambda security and contract tests (ADR Q §3.4, §9, Appendix B).
 * Section headers name the ADR §9 attack-checklist item each block proves.
 */

import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { gzipSync } from "node:zlib";
import {
	buildRawWebhookKey,
	INGRESS_REJECT_REASONS,
	ingestMessageSchema,
	parseIngestMessage,
	QUEUE_LOG_EVENTS,
} from "@repo/queue";
import { sha256Hex, verifyMetaSignature } from "@repo/queue/meta";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createIngressHandler } from "./handler";
import {
	awsError,
	BASE_ENV,
	captureLogs,
	fakePhoneNumberId,
	getEvent,
	makeKey,
	makeKeySet,
	metaBody,
	metaPayload,
	postEvent,
	randomSecret,
	responseJson,
	setupIngress,
	signBody,
	TEST_BUCKET,
	TEST_QUEUE_URL,
	verifyQuery,
} from "./testing";

vi.mock("@repo/queue/meta", async (importOriginal) => {
	const actual = await importOriginal<typeof import("@repo/queue/meta")>();
	return { ...actual, verifyMetaSignature: vi.fn(actual.verifyMetaSignature) };
});

vi.mock("node:crypto", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:crypto")>();
	return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

const MiB = 1024 * 1024;
const DEFAULT_CAP = 3 * MiB;
const RECEIVED_AT = "2026-11-18T10:00:00.000Z";

let logs: ReturnType<typeof captureLogs>;

beforeEach(() => {
	logs = captureLogs();
	vi.mocked(verifyMetaSignature).mockClear();
	vi.mocked(timingSafeEqual).mockClear();
});

afterEach(() => {
	vi.restoreAllMocks();
});

type Aws = ReturnType<typeof setupIngress>["aws"];

const expectNothingStored = (aws: Aws) => {
	expect(aws.state.s3Puts).toHaveLength(0);
	expect(aws.state.sqsSends).toHaveLength(0);
};

const expectRejected = (reason: string) => {
	const line = logs.last();
	expect(line.event).toBe("ingress.rejected");
	expect(line.reason).toBe(reason);
};

const sentMessage = (aws: Aws, index = 0) =>
	JSON.parse(String(aws.state.sqsSends[index]?.input.MessageBody)) as Record<
		string,
		unknown
	>;

const putMetadata = (aws: Aws, index = 0) =>
	aws.state.s3Puts[index]?.input.Metadata as Record<string, string>;

describe("routing", () => {
	it.each([
		["POST", "/webhooks/other"],
		["POST", "/webhooks/meta/"],
		["POST", "/webhooks/meta/extra"],
		["POST", "/"],
		["PUT", "/webhooks/meta"],
		["DELETE", "/webhooks/whatsapp"],
		["HEAD", "/webhooks/meta"],
		["OPTIONS", "/webhooks/meta"],
		["PATCH", "/webhooks/whatsapp"],
	])("%s %s is 404 bad_route and touches nothing", async (method, path) => {
		const { handler, aws, keySet } = setupIngress();
		const body = metaBody();
		const response = await handler(
			postEvent({
				method,
				path,
				body,
				signature: signBody(body, keySet.keys[0].appSecret),
			}),
		);
		expect(response.statusCode).toBe(404);
		expect(responseJson(response)).toEqual({ ok: false, error: "not_found" });
		expectRejected("bad_route");
		expect(aws.state.secretsCalls).toBe(0);
		expectNothingStored(aws);
	});

	it("an event without requestContext.http is 404, not a crash", async () => {
		const { handler, aws } = setupIngress();
		const response = await handler({ rawPath: "/webhooks/meta" });
		expect(response.statusCode).toBe(404);
		expect(aws.state.secretsCalls).toBe(0);
	});

	it("/webhooks/whatsapp keeps source whatsapp (dedupe prefix parity, ADR F3)", async () => {
		const { handler, aws, keySet } = setupIngress();
		const body = metaBody();
		const response = await handler(
			postEvent({
				path: "/webhooks/whatsapp",
				body,
				signature: signBody(body, keySet.keys[1].appSecret),
			}),
		);
		expect(response.statusCode).toBe(200);
		expect(putMetadata(aws).source).toBe("whatsapp");
		expect(logs.last()).toMatchObject({
			event: "ingress.accepted",
			source: "whatsapp",
		});
	});
});

describe("§9.1 forged, missing or malformed signatures → 401, nothing stored", () => {
	it("no signature header → 401 missing_signature, no key fetch, no S3/SQS", async () => {
		const { handler, aws } = setupIngress();
		const response = await handler(postEvent({ body: metaBody() }));
		expect(response.statusCode).toBe(401);
		expect(responseJson(response)).toEqual({
			ok: false,
			error: "invalid_signature",
		});
		expectRejected("missing_signature");
		expect(aws.state.secretsCalls).toBe(0);
		expectNothingStored(aws);
	});

	it("an empty signature header counts as missing", async () => {
		const { handler, aws } = setupIngress();
		const response = await handler(
			postEvent({ body: metaBody(), signature: "" }),
		);
		expect(response.statusCode).toBe(401);
		expectRejected("missing_signature");
		expectNothingStored(aws);
	});

	const hex64 = "ab".repeat(32);
	it.each([
		["63 hex digits", `sha256=${hex64.slice(1)}`],
		["65 hex digits", `sha256=${hex64}a`],
		["uppercase hex", `sha256=${hex64.toUpperCase()}`],
		["uppercase prefix", `SHA256=${hex64}`],
		["sha1 scheme", `sha1=${"ab".repeat(20)}`],
		["no scheme", hex64],
		["non-hex digits", `sha256=${"zz".repeat(32)}`],
		["leading space", ` sha256=${hex64}`],
		["trailing space", `sha256=${hex64} `],
		["two joined values", `sha256=${hex64},sha256=${hex64}`],
		["empty digest", "sha256="],
	])("%s → 401 malformed_signature before any key fetch", async (_label, signature) => {
		const { handler, aws } = setupIngress();
		const response = await handler(postEvent({ body: metaBody(), signature }));
		expect(response.statusCode).toBe(401);
		expectRejected("malformed_signature");
		expect(aws.state.secretsCalls).toBe(0);
		expect(verifyMetaSignature).not.toHaveBeenCalled();
		expectNothingStored(aws);
	});

	it("a guessed well-formed signature → 401 bad_signature; the response carries no secret", async () => {
		const { handler, aws, keySet } = setupIngress();
		const response = await handler(
			postEvent({ body: metaBody(), signature: `sha256=${"0".repeat(64)}` }),
		);
		expect(response.statusCode).toBe(401);
		expect(responseJson(response)).toEqual({
			ok: false,
			error: "invalid_signature",
		});
		for (const key of keySet.keys) {
			expect(JSON.stringify(response)).not.toContain(key.appSecret);
		}
		expectRejected("bad_signature");
		expectNothingStored(aws);
	});

	it("a signature made with a secret outside the key set → 401 bad_signature", async () => {
		const { handler, aws } = setupIngress();
		const body = metaBody();
		const response = await handler(
			postEvent({ body, signature: signBody(body, randomSecret()) }),
		);
		expect(response.statusCode).toBe(401);
		expectRejected("bad_signature");
		expectNothingStored(aws);
	});

	it("a genuine signature for a different body → 401 bad_signature", async () => {
		const { handler, aws, keySet } = setupIngress();
		const genuine = metaBody();
		const tampered = genuine.replace("synthetic", "tampered");
		const response = await handler(
			postEvent({
				body: tampered,
				signature: signBody(genuine, keySet.keys[0].appSecret),
			}),
		);
		expect(response.statusCode).toBe(401);
		expectRejected("bad_signature");
		expectNothingStored(aws);
	});

	it("a signature over the base64 text instead of the decoded bytes → 401", async () => {
		const { handler, aws, keySet } = setupIngress();
		const body = metaBody();
		const encoded = Buffer.from(body).toString("base64");
		const response = await handler(
			postEvent({
				body,
				base64: true,
				signature: signBody(encoded, keySet.keys[0].appSecret),
			}),
		);
		expect(response.statusCode).toBe(401);
		expectRejected("bad_signature");
		expectNothingStored(aws);
	});

	it("x-meta-signature is the fallback header (parity with the api)", async () => {
		const { handler, aws, keySet } = setupIngress();
		const body = metaBody();
		const signature = signBody(body, keySet.keys[0].appSecret);
		const response = await handler(
			postEvent({ body, headers: { "x-meta-signature": signature } }),
		);
		expect(response.statusCode).toBe(200);
		expect(putMetadata(aws)["hub-signature-256"]).toBe(signature);
	});

	it("x-hub-signature-256 wins over x-meta-signature (no fallback when it is present)", async () => {
		const { handler, aws, keySet } = setupIngress();
		const body = metaBody();
		const response = await handler(
			postEvent({
				body,
				signature: `sha256=${"0".repeat(64)}`,
				headers: {
					"x-meta-signature": signBody(body, keySet.keys[0].appSecret),
				},
			}),
		);
		expect(response.statusCode).toBe(401);
		expectRejected("bad_signature");
		expectNothingStored(aws);
	});
});

describe("§9.3 timing: every key is checked with timingSafeEqual over equal lengths", () => {
	it("a body signed with key #3 of 5 is accepted after all 5 keys were tried; the matched id is recorded", async () => {
		const { handler, aws, keySet } = setupIngress({ keys: 5 });
		const body = metaBody();
		const response = await handler(
			postEvent({ body, signature: signBody(body, keySet.keys[2].appSecret) }),
		);
		expect(response.statusCode).toBe(200);
		const secretsTried = vi
			.mocked(verifyMetaSignature)
			.mock.calls.map((call) => call[2]);
		expect(secretsTried).toEqual(keySet.keys.map((key) => key.appSecret));
		expect(putMetadata(aws)["edge-key"]).toBe(keySet.keys[2].id);
		expect(logs.last()).toMatchObject({
			event: "ingress.accepted",
			edgeKey: keySet.keys[2].id,
		});
		const comparisons = vi.mocked(timingSafeEqual).mock.calls;
		expect(comparisons).toHaveLength(5);
		for (const [left, right] of comparisons) {
			expect(left.byteLength).toBe(32);
			expect(right.byteLength).toBe(32);
		}
	});

	it("no early exit: a match on the first key still checks the other keys", async () => {
		const { handler, keySet } = setupIngress({ keys: 5 });
		const body = metaBody();
		await handler(
			postEvent({ body, signature: signBody(body, keySet.keys[0].appSecret) }),
		);
		expect(verifyMetaSignature).toHaveBeenCalledTimes(5);
	});

	it("a forged signature is compared against every key before the 401", async () => {
		const { handler, keySet } = setupIngress({ keys: 5 });
		const body = metaBody();
		const response = await handler(
			postEvent({ body, signature: signBody(body, randomSecret()) }),
		);
		expect(response.statusCode).toBe(401);
		expect(
			vi.mocked(verifyMetaSignature).mock.calls.map((call) => call[2]),
		).toEqual(keySet.keys.map((key) => key.appSecret));
	});

	it("an empty key set in the secret → 503, never accepted, nothing stored", async () => {
		const { handler, aws } = setupIngress();
		aws.setKeySet({ version: 1, keys: [] });
		const body = metaBody();
		for (const secret of ["", randomSecret()]) {
			const response = await handler(
				postEvent({
					body,
					signature: signBody(body, secret),
				}),
			);
			expect(response.statusCode).toBe(503);
			expect(responseJson(response)).toEqual({ ok: false });
		}
		expect(logs.last()).toMatchObject({
			event: "ingress.error",
			stage: "edge_keys",
			errorName: "EdgeKeySetError",
		});
		expectNothingStored(aws);
	});

	it("a secret without a value (created empty by Terraform) → 503", async () => {
		const { handler, aws } = setupIngress();
		aws.state.secretString = undefined;
		const body = metaBody();
		const response = await handler(
			postEvent({ body, signature: signBody(body, randomSecret()) }),
		);
		expect(response.statusCode).toBe(503);
		expectNothingStored(aws);
	});
});

describe("accepted delivery: S3 first, then the C3 ingest message", () => {
	it("stores the exact bytes under the hash-derived key with ChecksumSHA256 and metadata, then sends a valid ingest message", async () => {
		const { handler, aws, keySet } = setupIngress();
		const phoneNumberId = fakePhoneNumberId();
		const workspaceHint = randomUUID();
		const body = metaBody([phoneNumberId]);
		const signature = signBody(body, keySet.keys[1].appSecret);
		const response = await handler(
			postEvent({ body, signature, query: `w=${workspaceHint}` }),
		);

		expect(response.statusCode).toBe(200);
		expect(response.body).toBe('{"ok":true}');
		expect(response.headers["content-type"]).toContain("application/json");
		expect(aws.state.sequence).toEqual(["secrets", "s3", "sqs"]);

		const sha256 = createHash("sha256").update(body).digest("hex");
		const key = `webhook-raw/2026/11/18/${sha256}.json`;
		const put = aws.state.s3Puts[0];
		expect(put?.command).toBe("PutObjectCommand");
		expect(put?.input).toMatchObject({
			Bucket: TEST_BUCKET,
			Key: key,
			ContentType: "application/json",
			ChecksumSHA256: Buffer.from(sha256, "hex").toString("base64"),
		});
		expect(
			Buffer.from(put?.input.Body as Uint8Array).equals(Buffer.from(body)),
		).toBe(true);
		expect(putMetadata(aws)).toEqual({
			source: "meta",
			"hub-signature-256": signature,
			w: workspaceHint,
			"edge-key": keySet.keys[1].id,
			"received-at": RECEIVED_AT,
		});

		const send = aws.state.sqsSends[0];
		expect(send?.command).toBe("SendMessageCommand");
		expect(send?.input.QueueUrl).toBe(TEST_QUEUE_URL);
		const raw = String(send?.input.MessageBody);
		expect(ingestMessageSchema.safeParse(JSON.parse(raw)).success).toBe(true);
		expect(parseIngestMessage(raw)).toEqual({
			s3Key: key,
			sha256,
			receivedAt: RECEIVED_AT,
			phoneNumberId,
		});
		expect(JSON.parse(raw)).toEqual({
			s3Key: key,
			sha256,
			receivedAt: RECEIVED_AT,
			phoneNumberId,
		});

		expect(logs.last()).toEqual({
			event: "ingress.accepted",
			source: "meta",
			sha256: sha256.slice(0, 12),
			bodyBytes: Buffer.byteLength(body),
			edgeKey: keySet.keys[1].id,
			latencyMs: expect.any(Number),
		});
	});

	it("every AWS call carries the request deadline (abortSignal)", async () => {
		const { handler, aws, keySet } = setupIngress();
		const body = metaBody();
		await handler(
			postEvent({ body, signature: signBody(body, keySet.keys[0].appSecret) }),
		);
		expect(aws.state.s3Puts[0]?.options?.abortSignal).toBeInstanceOf(
			AbortSignal,
		);
		expect(aws.state.sqsSends[0]?.options?.abortSignal).toBeInstanceOf(
			AbortSignal,
		);
	});

	it("a hung S3 call is aborted at the deadline (remaining Lambda time) → 503, no SQS send", async () => {
		const { handler, aws, keySet } = setupIngress();
		aws.state.s3Hang = true;
		const body = metaBody();
		const started = Date.now();
		const response = await handler(
			postEvent({ body, signature: signBody(body, keySet.keys[0].appSecret) }),
			{ getRemainingTimeInMillis: () => 1300 },
		);
		expect(response.statusCode).toBe(503);
		expect(Date.now() - started).toBeLessThan(2000);
		expect(aws.state.sqsSends).toHaveLength(0);
		expect(logs.last()).toMatchObject({ event: "ingress.error", stage: "s3" });
	});

	it("valid signature + invalid JSON is stored and sent with phoneNumberId null", async () => {
		const { handler, aws, keySet } = setupIngress();
		const body = '{"object":"whatsapp_business_account","entry":[';
		const response = await handler(
			postEvent({ body, signature: signBody(body, keySet.keys[0].appSecret) }),
		);
		expect(response.statusCode).toBe(200);
		expect(
			Buffer.from(aws.state.s3Puts[0]?.input.Body as Uint8Array).toString(),
		).toBe(body);
		expect(sentMessage(aws).phoneNumberId).toBeNull();
		expect(
			parseIngestMessage(String(aws.state.sqsSends[0]?.input.MessageBody)),
		).not.toBeNull();
	});

	it.each([
		[
			"two different numbers (ambiguous)",
			() => metaPayload([fakePhoneNumberId(), fakePhoneNumberId()]),
		],
		[
			"no metadata",
			() => ({
				object: "whatsapp_business_account",
				entry: [{ id: "1", changes: [{ field: "messages", value: {} }] }],
			}),
		],
		["numeric phone_number_id", () => metaPayload([1555010042])],
		["object phone_number_id", () => metaPayload([{ id: "x" }])],
		["empty phone_number_id", () => metaPayload([""])],
		["phone_number_id over 128 chars", () => metaPayload(["9".repeat(129)])],
		["not an object", () => [1, 2, 3]],
	])("phoneNumberId is null for %s; the message still validates", async (_label, payload) => {
		const { handler, aws, keySet } = setupIngress();
		const body = JSON.stringify(payload());
		const response = await handler(
			postEvent({ body, signature: signBody(body, keySet.keys[0].appSecret) }),
		);
		expect(response.statusCode).toBe(200);
		expect(sentMessage(aws).phoneNumberId).toBeNull();
		expect(ingestMessageSchema.safeParse(sentMessage(aws)).success).toBe(true);
	});

	it("the same number in two entries is unambiguous", async () => {
		const { handler, aws, keySet } = setupIngress();
		const phoneNumberId = fakePhoneNumberId();
		const body = metaBody([phoneNumberId, phoneNumberId]);
		await handler(
			postEvent({ body, signature: signBody(body, keySet.keys[0].appSecret) }),
		);
		expect(sentMessage(aws).phoneNumberId).toBe(phoneNumberId);
	});

	it.each([
		["a non-UUID value", "w=not-a-uuid", undefined],
		["a UUID with junk", `w=${randomUUID()}x`, undefined],
		[
			"an injected header",
			`w=${encodeURIComponent(`${randomUUID()}\r\nx-amz-meta-evil: 1`)}`,
			undefined,
		],
		["no hint", "", undefined],
	])("the w hint is dropped for %s", async (_label, query, expected) => {
		const { handler, aws, keySet } = setupIngress();
		const body = metaBody();
		const response = await handler(
			postEvent({
				body,
				query,
				signature: signBody(body, keySet.keys[0].appSecret),
			}),
		);
		expect(response.statusCode).toBe(200);
		expect(putMetadata(aws).w).toBe(expected);
		expect(Object.keys(putMetadata(aws))).not.toContain("w");
	});

	it("the first w value is used when it repeats (URLSearchParams parity)", async () => {
		const { handler, aws, keySet } = setupIngress();
		const hint = randomUUID();
		const body = metaBody();
		await handler(
			postEvent({
				body,
				query: `w=${hint}&w=${randomUUID()}`,
				signature: signBody(body, keySet.keys[0].appSecret),
			}),
		);
		expect(putMetadata(aws).w).toBe(hint);
	});
});

describe("§9.11 S3/SQS failures and key integrity", () => {
	it("S3 failure → 503 {ok:false} and zero SQS sends", async () => {
		const { handler, aws, keySet } = setupIngress();
		aws.state.s3Error = awsError(
			"InternalError",
			`s3 down ${keySet.keys[0].appSecret}`,
		);
		const body = metaBody();
		const response = await handler(
			postEvent({ body, signature: signBody(body, keySet.keys[0].appSecret) }),
		);
		expect(response.statusCode).toBe(503);
		expect(responseJson(response)).toEqual({ ok: false });
		expect(aws.state.sqsSends).toHaveLength(0);
		expect(aws.state.sequence).toEqual(["secrets", "s3"]);
		expect(logs.last()).toMatchObject({
			event: "ingress.error",
			stage: "s3",
			errorName: "InternalError",
		});
		expect(logs.lines().join("\n")).not.toContain("s3 down");
	});

	it("SQS failure → 503 after the object was stored (Meta retries; the PUT is idempotent by key)", async () => {
		const { handler, aws, keySet } = setupIngress();
		aws.state.sqsError = awsError("ServiceUnavailable", "sqs down");
		const body = metaBody();
		const signature = signBody(body, keySet.keys[0].appSecret);
		const first = await handler(postEvent({ body, signature }));
		expect(first.statusCode).toBe(503);
		expect(aws.state.s3Puts).toHaveLength(1);
		expect(logs.last()).toMatchObject({
			event: "ingress.error",
			stage: "sqs",
			errorName: "ServiceUnavailable",
		});
		aws.state.sqsError = undefined;
		const retry = await handler(postEvent({ body, signature }));
		expect(retry.statusCode).toBe(200);
		expect(aws.state.s3Puts[1]?.input.Key).toBe(aws.state.s3Puts[0]?.input.Key);
	});

	it("the S3 key comes from the hash of the bytes, never from input", async () => {
		const { handler, aws, keySet, clock } = setupIngress();
		const body = metaBody();
		await handler(
			postEvent({
				body,
				query: "key=../../etc&s3Key=webhook-raw/x.json",
				headers: { "x-amz-meta-key": "evil" },
				signature: signBody(body, keySet.keys[0].appSecret),
			}),
		);
		expect(aws.state.s3Puts[0]?.input.Key).toBe(
			buildRawWebhookKey(sha256Hex(Buffer.from(body)), new Date(clock.now())),
		);
	});
});

describe("§9.4 replay of a captured delivery", () => {
	it("the same body maps to the same sha256 and S3 key; the next day keeps the sha256 (worker dedupes on it)", async () => {
		const { handler, aws, keySet, clock } = setupIngress();
		const body = metaBody();
		const signature = signBody(body, keySet.keys[0].appSecret);
		expect((await handler(postEvent({ body, signature }))).statusCode).toBe(
			200,
		);
		expect((await handler(postEvent({ body, signature }))).statusCode).toBe(
			200,
		);
		clock.advance(24 * 60 * 60 * 1000);
		expect((await handler(postEvent({ body, signature }))).statusCode).toBe(
			200,
		);

		const [first, second, nextDay] = aws.state.sqsSends.map(
			(send) =>
				JSON.parse(String(send.input.MessageBody)) as Record<string, string>,
		);
		expect(second?.s3Key).toBe(first?.s3Key);
		expect(second?.sha256).toBe(first?.sha256);
		expect(nextDay?.sha256).toBe(first?.sha256);
		expect(nextDay?.s3Key).toBe(`webhook-raw/2026/11/19/${first?.sha256}.json`);
	});
});

describe("§9.5 body size cap on decoded bytes; base64 and compressed bodies", () => {
	it("base64 bodies are decoded; the HMAC, hash and object use the decoded bytes", async () => {
		const { handler, aws, keySet } = setupIngress();
		const phoneNumberId = fakePhoneNumberId();
		const body = metaBody([phoneNumberId]);
		const response = await handler(
			postEvent({
				body,
				base64: true,
				signature: signBody(body, keySet.keys[0].appSecret),
			}),
		);
		expect(response.statusCode).toBe(200);
		expect(
			Buffer.from(aws.state.s3Puts[0]?.input.Body as Uint8Array).toString(),
		).toBe(body);
		expect(sentMessage(aws)).toMatchObject({
			sha256: sha256Hex(Buffer.from(body)),
			phoneNumberId,
		});
	});

	it.each([
		false,
		true,
	])("a body of exactly 3 MiB (default cap) is accepted, one byte more is 413 (base64: %s)", async (base64) => {
		const { handler, aws, keySet } = setupIngress({ keys: 2 });
		const atCap = Buffer.alloc(DEFAULT_CAP, 0x61);
		const ok = await handler(
			postEvent({
				body: atCap,
				base64,
				signature: signBody(atCap, keySet.keys[1].appSecret),
			}),
		);
		expect(ok.statusCode).toBe(200);
		expect((aws.state.s3Puts[0]?.input.Body as Uint8Array).byteLength).toBe(
			DEFAULT_CAP,
		);

		const overCap = Buffer.alloc(DEFAULT_CAP + 1, 0x61);
		const tooLarge = await handler(
			postEvent({
				body: overCap,
				base64,
				signature: signBody(overCap, keySet.keys[1].appSecret),
			}),
		);
		expect(tooLarge.statusCode).toBe(413);
		expect(responseJson(tooLarge)).toEqual({
			ok: false,
			error: "body_too_large",
		});
		expectRejected("body_too_large");
		expect(aws.state.s3Puts).toHaveLength(1);
		expect(aws.state.sqsSends).toHaveLength(1);
	});

	it("the cap counts UTF-8 bytes, not characters", async () => {
		const { handler, aws, keySet } = setupIngress({
			env: { INGRESS_MAX_BODY_BYTES: "1024" },
		});
		const atCap = "é".repeat(512);
		expect(
			(
				await handler(
					postEvent({
						body: atCap,
						signature: signBody(atCap, keySet.keys[0].appSecret),
					}),
				)
			).statusCode,
		).toBe(200);
		const overCap = `${atCap}a`;
		const response = await handler(
			postEvent({
				body: overCap,
				signature: signBody(overCap, keySet.keys[0].appSecret),
			}),
		);
		expect(response.statusCode).toBe(413);
		expect(aws.state.s3Puts).toHaveLength(1);
	});

	it("INGRESS_MAX_BODY_BYTES is honoured and the cap is checked before any key fetch", async () => {
		const { handler, aws, keySet } = setupIngress({
			env: { INGRESS_MAX_BODY_BYTES: "1024" },
		});
		const body = "x".repeat(1025);
		const response = await handler(
			postEvent({ body, signature: signBody(body, keySet.keys[0].appSecret) }),
		);
		expect(response.statusCode).toBe(413);
		expect(aws.state.secretsCalls).toBe(0);
		expectNothingStored(aws);
	});

	it("an oversized base64 body is rejected from its encoded length, before decoding", async () => {
		const { handler, aws } = setupIngress();
		const from = vi.spyOn(Buffer, "from");
		const encoded = "QUFB".repeat(DEFAULT_CAP / 3 + 1);
		const response = await handler({
			...postEvent({ signature: `sha256=${"ab".repeat(32)}` }),
			body: encoded,
			isBase64Encoded: true,
		});
		expect(response.statusCode).toBe(413);
		expect(from.mock.calls.some(([value]) => value === encoded)).toBe(false);
		expect(aws.state.secretsCalls).toBe(0);
		expectNothingStored(aws);
	});

	it("a gzip body is never inflated: HMAC, cap, hash and object use the received bytes", async () => {
		const { handler, aws, keySet } = setupIngress({
			env: { INGRESS_MAX_BODY_BYTES: "16384" },
		});
		const bomb = gzipSync(Buffer.alloc(8 * MiB, 0x20));
		expect(bomb.byteLength).toBeLessThan(16_384);
		const response = await handler(
			postEvent({
				body: bomb,
				base64: true,
				headers: { "content-encoding": "gzip" },
				signature: signBody(bomb, keySet.keys[0].appSecret),
			}),
		);
		expect(response.statusCode).toBe(200);
		expect(
			Buffer.from(aws.state.s3Puts[0]?.input.Body as Uint8Array).equals(bomb),
		).toBe(true);
		expect(sentMessage(aws)).toMatchObject({
			sha256: sha256Hex(bomb),
			phoneNumberId: null,
		});
	});
});

describe("§9.6 edge key cache: TTL, refetch rate limit, fail closed", () => {
	const forgedFlood = async (
		handler: ReturnType<typeof setupIngress>["handler"],
		count: number,
	) => {
		const body = metaBody();
		const statuses = new Set<number>();
		for (let index = 0; index < count; index += 1) {
			const response = await handler(
				postEvent({ body, signature: signBody(body, randomSecret()) }),
			);
			statuses.add(response.statusCode);
		}
		return [...statuses];
	};

	it("a flood of bad signatures refetches the key set at most once per 60 s per container", async () => {
		const { handler, aws, clock } = setupIngress({ keys: 2 });
		expect(await forgedFlood(handler, 1)).toEqual([401]);
		expect(aws.state.secretsCalls).toBe(1);

		for (let second = 0; second < 50; second += 1) {
			clock.advance(1000);
			await forgedFlood(handler, 2);
		}
		expect(aws.state.secretsCalls).toBe(1);

		clock.advance(11_000);
		expect(await forgedFlood(handler, 200)).toEqual([401]);
		expect(aws.state.secretsCalls).toBe(2);

		clock.advance(59_000);
		await forgedFlood(handler, 200);
		expect(aws.state.secretsCalls).toBe(2);

		clock.advance(2000);
		await forgedFlood(handler, 200);
		expect(aws.state.secretsCalls).toBe(3);
		expectNothingStored(aws);
		expect(
			logs.events().filter((line) => line.reason === "bad_signature"),
		).toHaveLength(1 + 100 + 200 + 200 + 200);
	});

	it("a failed refetch answers 503 once and is not retried within 60 s (no fail-open, no hammering)", async () => {
		const { handler, aws, clock } = setupIngress({ keys: 2 });
		await forgedFlood(handler, 1);
		clock.advance(61_000);
		aws.state.secretsError = awsError("ThrottlingException", "slow down");
		const body = metaBody();
		const first = await handler(
			postEvent({ body, signature: signBody(body, randomSecret()) }),
		);
		expect(first.statusCode).toBe(503);
		expect(aws.state.secretsCalls).toBe(2);
		expect(await forgedFlood(handler, 100)).toEqual([401]);
		expect(aws.state.secretsCalls).toBe(2);
		clock.advance(60_000);
		await forgedFlood(handler, 100);
		expect(aws.state.secretsCalls).toBe(3);
		expectNothingStored(aws);
	});

	it("a key added to the secret is accepted once the cached set is older than 60 s", async () => {
		const { handler, aws, clock, keySet } = setupIngress({ keys: 1 });
		const warm = metaBody();
		await handler(
			postEvent({
				body: warm,
				signature: signBody(warm, keySet.keys[0].appSecret),
			}),
		);
		const added = makeKey();
		aws.setKeySet({ version: 1, keys: [...keySet.keys, added] });
		const body = metaBody();
		const signature = signBody(body, added.appSecret);

		expect((await handler(postEvent({ body, signature }))).statusCode).toBe(
			401,
		);
		expect(aws.state.secretsCalls).toBe(1);

		clock.advance(60_001);
		expect((await handler(postEvent({ body, signature }))).statusCode).toBe(
			200,
		);
		expect(aws.state.secretsCalls).toBe(2);
		expect(putMetadata(aws, 1)["edge-key"]).toBe(added.id);
	});

	it("the set is cached for INGRESS_EDGE_KEYS_TTL_MS (default 300000) and refetched after it", async () => {
		const { handler, aws, clock, keySet } = setupIngress();
		const body = metaBody();
		const signature = signBody(body, keySet.keys[0].appSecret);
		for (let index = 0; index < 20; index += 1) {
			expect((await handler(postEvent({ body, signature }))).statusCode).toBe(
				200,
			);
			clock.advance(14_000);
		}
		expect(aws.state.secretsCalls).toBe(1);
		clock.advance(30_000);
		await handler(postEvent({ body, signature }));
		expect(aws.state.secretsCalls).toBe(2);
	});

	it("a custom TTL is honoured", async () => {
		const { handler, aws, clock, keySet } = setupIngress({
			env: { INGRESS_EDGE_KEYS_TTL_MS: "120000" },
		});
		const body = metaBody();
		const signature = signBody(body, keySet.keys[0].appSecret);
		await handler(postEvent({ body, signature }));
		clock.advance(119_000);
		await handler(postEvent({ body, signature }));
		expect(aws.state.secretsCalls).toBe(1);
		clock.advance(2000);
		await handler(postEvent({ body, signature }));
		expect(aws.state.secretsCalls).toBe(2);
	});

	it("Secrets Manager failure at cold start → 503 {ok:false}, nothing stored, errorName only in the log", async () => {
		const { handler, aws, keySet } = setupIngress();
		aws.state.secretsError = awsError(
			"InternalServiceError",
			`secrets down ${keySet.keys[0].appSecret}`,
		);
		const body = metaBody();
		const response = await handler(
			postEvent({ body, signature: signBody(body, keySet.keys[0].appSecret) }),
		);
		expect(response.statusCode).toBe(503);
		expect(responseJson(response)).toEqual({ ok: false });
		expectNothingStored(aws);
		expect(logs.last()).toMatchObject({
			event: "ingress.error",
			stage: "edge_keys",
			errorName: "InternalServiceError",
		});
		expect(logs.lines().join("\n")).not.toContain("secrets down");
	});

	it("an expired set whose refresh fails is not used stale: 503 until Secrets Manager answers", async () => {
		const { handler, aws, clock, keySet } = setupIngress();
		const body = metaBody();
		const signature = signBody(body, keySet.keys[0].appSecret);
		await handler(postEvent({ body, signature }));
		clock.advance(300_001);
		aws.state.secretsError = awsError("InternalServiceError", "down");
		expect((await handler(postEvent({ body, signature }))).statusCode).toBe(
			503,
		);
		clock.advance(10_000);
		aws.state.secretsError = undefined;
		expect((await handler(postEvent({ body, signature }))).statusCode).toBe(
			200,
		);
	});

	it("while Secrets Manager is failing, fetches are spaced out (fast 503s, no per-request hammering)", async () => {
		const { handler, aws, clock, keySet } = setupIngress();
		aws.state.secretsError = awsError("InternalServiceError", "down");
		const body = metaBody();
		const signature = signBody(body, keySet.keys[0].appSecret);
		for (let index = 0; index < 50; index += 1) {
			expect((await handler(postEvent({ body, signature }))).statusCode).toBe(
				503,
			);
		}
		expect(aws.state.secretsCalls).toBe(1);
		clock.advance(5000);
		await handler(postEvent({ body, signature }));
		expect(aws.state.secretsCalls).toBe(2);
	});
});

describe("§9.7 GET verify challenge", () => {
	const challenge = "1158201444";

	it("echoes the challenge as text/plain + nosniff after a token match (key #2 of 3)", async () => {
		const { handler, keySet } = setupIngress();
		const response = await handler(
			getEvent(
				verifyQuery({
					"hub.mode": "subscribe",
					"hub.verify_token": keySet.keys[1].verifyToken,
					"hub.challenge": challenge,
				}),
			),
		);
		expect(response.statusCode).toBe(200);
		expect(response.body).toBe(challenge);
		expect(response.headers["content-type"]).toMatch(/^text\/plain/);
		expect(response.headers["x-content-type-options"]).toBe("nosniff");
		expect(logs.last()).toMatchObject({
			event: "ingress.challenge",
			source: "meta",
			edgeKey: keySet.keys[1].id,
		});
	});

	it("works on /webhooks/whatsapp and accepts the full charset up to 128 characters", async () => {
		const { handler, keySet } = setupIngress();
		const longest = `${"Az09_-".repeat(21)}xy`;
		expect(longest).toHaveLength(128);
		const response = await handler(
			getEvent(
				verifyQuery({
					"hub.mode": "subscribe",
					"hub.verify_token": keySet.keys[0].verifyToken,
					"hub.challenge": longest,
				}),
				"/webhooks/whatsapp",
			),
		);
		expect(response.statusCode).toBe(200);
		expect(response.body).toBe(longest);
	});

	it("compares the token against every key in constant time (equal-length digests)", async () => {
		const { handler, keySet } = setupIngress({ keys: 4 });
		await handler(
			getEvent(
				verifyQuery({
					"hub.mode": "subscribe",
					"hub.verify_token": keySet.keys[0].verifyToken,
					"hub.challenge": challenge,
				}),
			),
		);
		const comparisons = vi.mocked(timingSafeEqual).mock.calls;
		expect(comparisons).toHaveLength(4);
		for (const [left, right] of comparisons) {
			expect(left.byteLength).toBe(32);
			expect(right.byteLength).toBe(32);
		}
	});

	const rejected = async (query: string, expectSecretsCall = false) => {
		const { handler, aws } = setupIngress();
		const response = await handler(getEvent(query));
		expect(response.statusCode).toBe(400);
		expect(responseJson(response)).toEqual({
			ok: false,
			error: "verification_failed",
		});
		expect(response.body).not.toContain("<");
		expectRejected("bad_challenge");
		expect(aws.state.secretsCalls).toBe(expectSecretsCall ? 1 : 0);
		expectNothingStored(aws);
	};

	it("a wrong token → 400 verification_failed", async () => {
		await rejected(
			verifyQuery({
				"hub.mode": "subscribe",
				"hub.verify_token": randomSecret(),
				"hub.challenge": challenge,
			}),
			true,
		);
	});

	it.each([
		["script tag", "<script>alert(1)</script>"],
		["space", "abc def"],
		["dot", "abc.def"],
		["unicode", "abcé"],
		["newline", "abc\ndef"],
		["129 characters", "a".repeat(129)],
	])("a challenge with a %s is never echoed (400, no key fetch)", async (_label, value) => {
		await rejected(
			verifyQuery({
				"hub.mode": "subscribe",
				"hub.verify_token": randomSecret(),
				"hub.challenge": value,
			}),
		);
	});

	it.each([
		["no parameters", ""],
		[
			"no mode",
			verifyQuery({ "hub.verify_token": "t", "hub.challenge": challenge }),
		],
		[
			"mode other than subscribe",
			verifyQuery({
				"hub.mode": "unsubscribe",
				"hub.verify_token": "t",
				"hub.challenge": challenge,
			}),
		],
		[
			"no token",
			verifyQuery({ "hub.mode": "subscribe", "hub.challenge": challenge }),
		],
		[
			"empty token",
			verifyQuery({
				"hub.mode": "subscribe",
				"hub.verify_token": "",
				"hub.challenge": challenge,
			}),
		],
		[
			"no challenge",
			verifyQuery({ "hub.mode": "subscribe", "hub.verify_token": "t" }),
		],
		[
			"empty challenge",
			verifyQuery({
				"hub.mode": "subscribe",
				"hub.verify_token": "t",
				"hub.challenge": "",
			}),
		],
	])("%s → 400 verification_failed", async (_label, query) => {
		await rejected(query);
	});

	it("a key without verifyToken never matches", async () => {
		const keySet = makeKeySet(1);
		const { handler } = setupIngress({
			keySet: {
				version: 1,
				keys: [
					{ id: "platform", appSecret: keySet.keys[0].appSecret } as never,
				],
			},
		});
		for (const token of ["undefined", "null", " "]) {
			const response = await handler(
				getEvent(
					verifyQuery({
						"hub.mode": "subscribe",
						"hub.verify_token": token,
						"hub.challenge": challenge,
					}),
				),
			);
			expect(response.statusCode).toBe(400);
		}
	});

	it("Secrets Manager failure on GET → 503", async () => {
		const { handler, aws, keySet } = setupIngress();
		aws.state.secretsError = awsError("InternalServiceError", "down");
		const response = await handler(
			getEvent(
				verifyQuery({
					"hub.mode": "subscribe",
					"hub.verify_token": keySet.keys[0].verifyToken,
					"hub.challenge": challenge,
				}),
			),
		);
		expect(response.statusCode).toBe(503);
		expect(response.body).not.toContain(challenge);
	});
});

describe("§9.8 logs carry no body, signature, secret, verify token, query string, phone id or headers", () => {
	it("every line is one Appendix B JSON object free of sensitive values", async () => {
		const { handler, aws, keySet, clock } = setupIngress({ keys: 3 });
		const phoneNumberId = fakePhoneNumberId();
		const workspaceHint = randomUUID();
		const body = metaBody([phoneNumberId]);
		const signature = signBody(body, keySet.keys[2].appSecret);
		const forged = signBody(body, randomSecret());
		const query = `w=${workspaceHint}`;
		const challenge = "Ch4llenge_value-123";
		const responses = [
			await handler(postEvent({ body, signature, query })),
			await handler(postEvent({ body, signature: forged, query })),
			await handler(postEvent({ body, query })),
			await handler(
				postEvent({ body, signature: signature.toUpperCase(), query }),
			),
			await handler(postEvent({ body, signature, query, path: "/nope" })),
			await handler(
				getEvent(
					`${verifyQuery({ "hub.mode": "subscribe", "hub.verify_token": keySet.keys[1].verifyToken, "hub.challenge": challenge })}&${query}`,
				),
			),
			await handler(
				getEvent(
					verifyQuery({
						"hub.mode": "subscribe",
						"hub.verify_token": keySet.keys[0].verifyToken,
						"hub.challenge": "<b>",
					}),
				),
			),
		];
		aws.state.s3Error = awsError("InternalError", `boom ${body}`);
		responses.push(await handler(postEvent({ body, signature, query })));
		aws.state.s3Error = undefined;
		aws.state.sqsError = awsError("InternalError", `boom ${signature}`);
		responses.push(await handler(postEvent({ body, signature, query })));
		aws.state.sqsError = undefined;
		clock.advance(400_000);
		aws.state.secretsError = awsError(
			"InternalError",
			`boom ${keySet.keys[0].appSecret}`,
		);
		responses.push(await handler(postEvent({ body, signature, query })));
		const big = "y".repeat(DEFAULT_CAP + 1);
		responses.push(await handler(postEvent({ body: big, signature, query })));

		const lines = logs.lines();
		expect(lines.length).toBe(responses.length);
		const forbidden = [
			body,
			body.slice(20, 60),
			signature,
			signature.slice("sha256=".length),
			forged.slice("sha256=".length),
			query,
			workspaceHint,
			phoneNumberId,
			challenge,
			"x-hub-signature-256",
			"facebookexternalua",
			"application/json",
			"boom",
			...keySet.keys.flatMap((key) => [key.appSecret, key.verifyToken]),
		];
		const allowedKeys = new Set([
			"event",
			"reason",
			"source",
			"stage",
			"errorName",
			"sha256",
			"bodyBytes",
			"edgeKey",
			"latencyMs",
		]);
		const events = new Set<string>(Object.values(QUEUE_LOG_EVENTS));
		for (const line of lines) {
			expect(line).not.toContain("\n");
			const parsed = JSON.parse(line) as Record<string, unknown>;
			expect(events.has(String(parsed.event))).toBe(true);
			expect(String(parsed.event).startsWith("ingress.")).toBe(true);
			if (parsed.event === "ingress.rejected") {
				expect(INGRESS_REJECT_REASONS).toContain(parsed.reason);
			} else {
				expect(parsed.reason).toBeUndefined();
			}
			for (const key of Object.keys(parsed)) {
				expect(allowedKeys.has(key)).toBe(true);
			}
			if (parsed.sha256 !== undefined) {
				expect(parsed.sha256).toMatch(/^[0-9a-f]{12}$/);
			}
			for (const value of forbidden) {
				expect(line).not.toContain(value);
			}
		}
		for (const response of responses.filter((r) => r.statusCode !== 200)) {
			for (const key of keySet.keys) {
				expect(response.body).not.toContain(key.appSecret);
				expect(response.body).not.toContain(key.verifyToken);
			}
		}
	});

	it("the bad_signature line matches the CloudWatch metric filter terms literally", async () => {
		const { handler } = setupIngress();
		const body = metaBody();
		await handler(
			postEvent({ body, signature: signBody(body, randomSecret()) }),
		);
		const line = logs.lines().at(-1) ?? "";
		expect(line).toContain('"event":"ingress.rejected"');
		expect(line).toContain('"reason":"bad_signature"');
		expect(logs.spy).toHaveBeenCalledTimes(1);
	});
});

describe("configuration", () => {
	it.each([
		["INGEST_QUEUE_URL missing", { INGEST_QUEUE_URL: undefined }],
		[
			"INGEST_QUEUE_URL not an SQS URL",
			{ INGEST_QUEUE_URL: "https://example.com/queue" },
		],
		["INGEST_RAW_BUCKET missing", { INGEST_RAW_BUCKET: undefined }],
		[
			"INGRESS_EDGE_KEYS_SECRET_ARN missing",
			{ INGRESS_EDGE_KEYS_SECRET_ARN: undefined },
		],
		["INGRESS_MAX_BODY_BYTES not a number", { INGRESS_MAX_BODY_BYTES: "3MB" }],
		["INGRESS_EDGE_KEYS_TTL_MS negative", { INGRESS_EDGE_KEYS_TTL_MS: "-1" }],
	])("%s → 503 ingress.error stage config, nothing stored", async (_label, env) => {
		const { handler, aws, keySet } = setupIngress({ env });
		const body = metaBody();
		const response = await handler(
			postEvent({ body, signature: signBody(body, keySet.keys[0].appSecret) }),
		);
		expect(response.statusCode).toBe(503);
		expect(logs.last()).toMatchObject({
			event: "ingress.error",
			stage: "config",
		});
		expect(aws.state.secretsCalls).toBe(0);
		expectNothingStored(aws);
	});

	it("reads the environment and builds the clients once per container", async () => {
		const keySet = makeKeySet(1);
		const setup = setupIngress({ keySet });
		let reads = 0;
		const env = new Proxy(
			{ ...BASE_ENV },
			{
				get(target, property: string) {
					if (property === "INGEST_QUEUE_URL") reads += 1;
					return target[property as keyof typeof target];
				},
			},
		);
		const handler = createIngressHandler({
			env,
			now: setup.clock.now,
			clients: setup.aws.clients,
		});
		const body = metaBody();
		const signature = signBody(body, keySet.keys[0].appSecret);
		for (let index = 0; index < 5; index += 1) {
			expect((await handler(postEvent({ body, signature }))).statusCode).toBe(
				200,
			);
		}
		expect(reads).toBe(1);
	});
});
