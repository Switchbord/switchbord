import { createHash } from "node:crypto";
import {
	GetObjectCommand,
	NoSuchKey,
	PutObjectCommand,
} from "@aws-sdk/client-s3";
import { describe, expect, it } from "vitest";
import {
	buildRawWebhookKey,
	QueueConfigError,
	RAW_METADATA_KEYS,
} from "./index";
import { createRawWebhookStore, type S3ClientLike } from "./raw-store";

const BUCKET = "sb12-webhook-raw-test-eu-south-1";
const RAW = Buffer.from(
	'{"object":"whatsapp_business_account","entry":[]}',
	"utf8",
);
const SHA = createHash("sha256").update(RAW).digest("hex");
const KEY = buildRawWebhookKey(SHA, new Date("2026-11-18T10:00:00Z"));
const METADATA = {
	[RAW_METADATA_KEYS.source]: "meta",
	[RAW_METADATA_KEYS.signature]: `sha256=${"0".repeat(64)}`,
	[RAW_METADATA_KEYS.workspaceHint]: "9c8b7a6d-5e4f-4a3b-9c2d-1e0f9a8b7c6d",
	[RAW_METADATA_KEYS.edgeKey]: "platform",
	[RAW_METADATA_KEYS.receivedAt]: "2026-11-18T10:00:00.000Z",
};

const fakeS3 = (respond: (command: unknown) => unknown = () => ({})) => {
	const calls: { command: unknown; options: unknown }[] = [];
	const client: S3ClientLike = {
		send: async (command, options) => {
			calls.push({ command, options });
			return respond(command);
		},
	};
	return { client, calls };
};

describe("createRawWebhookStore", () => {
	it("validates region and bucket", () => {
		expect(() => createRawWebhookStore({ region: "", bucket: BUCKET })).toThrow(
			QueueConfigError,
		);
		for (const bucket of ["", "Upper", "a", "has_underscore", "x".repeat(64)]) {
			expect(() =>
				createRawWebhookStore({ region: "eu-south-1", bucket }),
			).toThrow(QueueConfigError);
		}
		expect(() =>
			createRawWebhookStore({ region: "eu-south-1", bucket: BUCKET }),
		).not.toThrow();
	});

	describe("put", () => {
		it("writes JSON with ChecksumSHA256 = base64 of the digest and the metadata", async () => {
			const { client, calls } = fakeS3();
			const store = createRawWebhookStore({
				region: "eu-south-1",
				bucket: BUCKET,
				client,
			});
			await store.put({ key: KEY, body: RAW, sha256: SHA, metadata: METADATA });
			expect(calls).toHaveLength(1);
			const command = calls[0]?.command as PutObjectCommand;
			expect(command).toBeInstanceOf(PutObjectCommand);
			expect(command.input).toEqual({
				Bucket: BUCKET,
				Key: KEY,
				Body: RAW,
				ContentType: "application/json",
				ChecksumSHA256: createHash("sha256").update(RAW).digest("base64"),
				Metadata: METADATA,
			});
			expect(
				Buffer.from(command.input.ChecksumSHA256 ?? "", "base64").toString(
					"hex",
				),
			).toBe(SHA);
		});

		it.each([
			["key outside the layout", { key: `other/${SHA}.json` }],
			[
				"key for another hash",
				{ key: buildRawWebhookKey("b".repeat(64), new Date()) },
			],
			["uppercase sha256", { sha256: SHA.toUpperCase() }],
			["body not bytes", { body: "{}" }],
			["metadata key not lowercase", { metadata: { Source: "meta" } }],
			["metadata value not ASCII", { metadata: { source: "mèta" } }],
			["metadata value with a newline", { metadata: { source: "meta\nx" } }],
			["metadata over 2 KB", { metadata: { source: "m".repeat(2100) } }],
		])("rejects %s before any S3 call", async (_label, override) => {
			const { client, calls } = fakeS3();
			const store = createRawWebhookStore({
				region: "eu-south-1",
				bucket: BUCKET,
				client,
			});
			await expect(
				store.put({
					key: KEY,
					body: RAW,
					sha256: SHA,
					metadata: METADATA,
					...override,
				} as never),
			).rejects.toThrow(RangeError);
			expect(calls).toHaveLength(0);
		});

		it("propagates S3 errors (e.g. BadDigest when the bytes were corrupted)", async () => {
			const { client } = fakeS3(() => {
				throw Object.assign(new Error("checksum mismatch"), {
					name: "BadDigest",
				});
			});
			const store = createRawWebhookStore({
				region: "eu-south-1",
				bucket: BUCKET,
				client,
			});
			await expect(
				store.put({ key: KEY, body: RAW, sha256: SHA, metadata: METADATA }),
			).rejects.toMatchObject({ name: "BadDigest" });
		});
	});

	describe("get", () => {
		it("returns the bytes and metadata, asking S3 to validate the checksum", async () => {
			const { client, calls } = fakeS3(() => ({
				Body: { transformToByteArray: async () => new Uint8Array(RAW) },
				Metadata: METADATA,
			}));
			const store = createRawWebhookStore({
				region: "eu-south-1",
				bucket: BUCKET,
				client,
			});
			const signal = new AbortController().signal;
			const object = await store.get(KEY, { signal });
			expect(Buffer.isBuffer(object?.body)).toBe(true);
			expect(object?.body.equals(RAW)).toBe(true);
			expect(object?.metadata).toEqual(METADATA);
			const command = calls[0]?.command as GetObjectCommand;
			expect(command).toBeInstanceOf(GetObjectCommand);
			expect(command.input).toEqual({
				Bucket: BUCKET,
				Key: KEY,
				ChecksumMode: "ENABLED",
			});
			expect(calls[0]?.options).toMatchObject({ abortSignal: signal });
		});

		it("returns empty metadata when S3 sends none", async () => {
			const { client } = fakeS3(() => ({
				Body: { transformToByteArray: async () => new Uint8Array(RAW) },
			}));
			const store = createRawWebhookStore({
				region: "eu-south-1",
				bucket: BUCKET,
				client,
			});
			expect((await store.get(KEY))?.metadata).toEqual({});
		});

		it("returns null for NoSuchKey (instance or name)", async () => {
			for (const error of [
				new NoSuchKey({ message: "missing", $metadata: {} }),
				Object.assign(new Error("missing"), { name: "NoSuchKey" }),
			]) {
				const { client } = fakeS3(() => {
					throw error;
				});
				const store = createRawWebhookStore({
					region: "eu-south-1",
					bucket: BUCKET,
					client,
				});
				await expect(store.get(KEY)).resolves.toBeNull();
			}
		});

		it("throws other errors (AccessDenied is also what S3 answers for a missing key without ListBucket)", async () => {
			for (const name of ["AccessDenied", "TimeoutError", "InternalError"]) {
				const { client } = fakeS3(() => {
					throw Object.assign(new Error(name), { name });
				});
				const store = createRawWebhookStore({
					region: "eu-south-1",
					bucket: BUCKET,
					client,
				});
				await expect(store.get(KEY)).rejects.toMatchObject({ name });
			}
		});

		it("rejects keys outside webhook-raw/ and empty bodies", async () => {
			const { client, calls } = fakeS3(() => ({}));
			const store = createRawWebhookStore({
				region: "eu-south-1",
				bucket: BUCKET,
				client,
			});
			await expect(store.get("other/key.json")).rejects.toThrow(RangeError);
			expect(calls).toHaveLength(0);
			await expect(store.get(KEY)).rejects.toThrow(/no body/);
		});
	});
});
