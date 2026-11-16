import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildS3ClientConfig,
	createPresignedGetUrl,
	createPresignedUpload,
	getProviderFetchUrl,
	getPublicUrl,
	PresignedUploadError,
	resetStorageClientForTests,
	resolveProviderMediaUrl,
	uploadFile,
} from "./client";
import {
	buildMediaCachePolicy,
	keys,
	resolveForcePathStyle,
	resolveMediaUrlTtlSeconds,
	resolveStorageRegion,
} from "./keys";

const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const OTHER_WS = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const BUCKET = "sb12-media-test-eu-south-1";
const LEGACY = "https://minio-legacy.example.up.railway.app";
const MEDIA_KEY = `${WS}/2026-07-08/wamid.HBgM-abc123de.jpg`;

// Dummy, non-functional test credentials: presigning is pure computation.
const stubRealS3 = () => {
	vi.stubEnv("STORAGE_DRIVER", "aws_s3");
	vi.stubEnv("STORAGE_REGION", "eu-south-1");
	vi.stubEnv("STORAGE_BUCKET", BUCKET);
	vi.stubEnv("STORAGE_ACCESS_KEY", "test-access-key-id");
	vi.stubEnv("STORAGE_SECRET_KEY", "test-secret-value");
	vi.stubEnv("STORAGE_ENDPOINT", "");
	vi.stubEnv("STORAGE_PUBLIC_URL", "");
	vi.stubEnv("STORAGE_FORCE_PATH_STYLE", "");
	vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", LEGACY);
};

beforeEach(() => {
	resetStorageClientForTests();
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	resetStorageClientForTests();
});

describe("real-S3 client config (BORD-1109)", () => {
	it("aws_s3: no endpoint, virtual-hosted, env region, default credential chain", () => {
		const config = buildS3ClientConfig({
			STORAGE_DRIVER: "aws_s3",
			STORAGE_REGION: "eu-south-1",
			// A leftover MinIO endpoint must not leak into real-S3 mode.
			STORAGE_ENDPOINT: "http://minio.internal:9000",
		} as never);
		expect(config.endpoint).toBeUndefined();
		expect(config.forcePathStyle).toBe(false);
		expect(config.region).toBe("eu-south-1");
		expect(config.credentials).toBeUndefined();
	});

	it("aws_s3 uses static keys only when both are set", () => {
		const config = buildS3ClientConfig({
			STORAGE_DRIVER: "aws_s3",
			STORAGE_REGION: "eu-south-1",
			STORAGE_ACCESS_KEY: "test-access-key-id",
			STORAGE_SECRET_KEY: "test-secret-value",
		} as never);
		expect(config.credentials).toEqual({
			accessKeyId: "test-access-key-id",
			secretAccessKey: "test-secret-value",
		});
	});

	it("aws_s3 without STORAGE_REGION fails loudly instead of guessing", () => {
		expect(() => resolveStorageRegion({ STORAGE_DRIVER: "aws_s3" })).toThrow(
			/STORAGE_REGION is required/,
		);
	});

	it("s3_compatible (MinIO) keeps endpoint, path-style and eu-central-1", () => {
		const config = buildS3ClientConfig({
			STORAGE_DRIVER: "s3_compatible",
			STORAGE_ENDPOINT: "http://minio.internal:9000",
		} as never);
		expect(config.endpoint).toBe("http://minio.internal:9000");
		expect(config.forcePathStyle).toBe(true);
		expect(config.region).toBe("eu-central-1");
	});

	it("keys() no longer forces path-style for aws_s3 when the env var is unset", () => {
		stubRealS3();
		expect(resolveForcePathStyle(keys())).toBe(false);
		vi.stubEnv("STORAGE_DRIVER", "s3_compatible");
		expect(resolveForcePathStyle(keys())).toBe(true);
	});

	it("uploads into the physical bucket under the logical-bucket prefix", async () => {
		stubRealS3();
		const send = vi
			.spyOn(S3Client.prototype, "send")
			.mockResolvedValue({} as never);
		const url = await uploadFile(
			"message-media",
			MEDIA_KEY,
			Buffer.from("x"),
			"image/jpeg",
		);
		const command = send.mock.calls[0]?.[0] as PutObjectCommand;
		expect(command).toBeInstanceOf(PutObjectCommand);
		expect(command.input.Bucket).toBe(BUCKET);
		expect(command.input.Key).toBe(`message-media/${MEDIA_KEY}`);
		expect(url).toBe(
			`https://${BUCKET}.s3.eu-south-1.amazonaws.com/message-media/${MEDIA_KEY}`,
		);
	});

	it("flag-off MinIO public URLs are unchanged", () => {
		vi.stubEnv("STORAGE_DRIVER", "s3_compatible");
		vi.stubEnv("STORAGE_PUBLIC_URL", "https://media.example.com/");
		vi.stubEnv("STORAGE_BUCKET", "");
		expect(getPublicUrl("message-media", MEDIA_KEY)).toBe(
			`https://media.example.com/message-media/${MEDIA_KEY}`,
		);
	});
});

describe("presigned GET (TTL + Cache-Control)", () => {
	it("signs a virtual-hosted URL with the TTL and a private Cache-Control override", async () => {
		stubRealS3();
		const policy = buildMediaCachePolicy(resolveMediaUrlTtlSeconds(keys()));
		expect(policy).toMatchObject({
			ttlSeconds: 600,
			redirectCacheControl: "private, max-age=150",
			objectCacheControl: "private, max-age=600",
		});
		const url = new URL(
			await createPresignedGetUrl("message-media", MEDIA_KEY, {
				expiresInSeconds: policy.ttlSeconds,
				responseCacheControl: policy.objectCacheControl,
				signingWindowSeconds: policy.signingWindowSeconds,
			}),
		);
		expect(url.host).toBe(`${BUCKET}.s3.eu-south-1.amazonaws.com`);
		expect(decodeURIComponent(url.pathname)).toBe(
			`/message-media/${MEDIA_KEY}`,
		);
		expect(url.searchParams.get("X-Amz-Expires")).toBe("600");
		expect(url.searchParams.get("response-cache-control")).toBe(
			"private, max-age=600",
		);
		expect(url.searchParams.get("X-Amz-Credential")).toContain(
			"/eu-south-1/s3/aws4_request",
		);
	});

	it("honours STORAGE_MEDIA_URL_TTL_SECONDS and clamps garbage", () => {
		expect(resolveMediaUrlTtlSeconds({})).toBe(600);
		expect(
			resolveMediaUrlTtlSeconds({ STORAGE_MEDIA_URL_TTL_SECONDS: "300" }),
		).toBe(300);
		expect(
			resolveMediaUrlTtlSeconds({ STORAGE_MEDIA_URL_TTL_SECONDS: "5" }),
		).toBe(60);
		expect(
			resolveMediaUrlTtlSeconds({ STORAGE_MEDIA_URL_TTL_SECONDS: "10m" }),
		).toBe(600);
	});

	it("quantises the signing date so repeat requests reuse one URL per window", async () => {
		stubRealS3();
		const sign = (iso: string) =>
			createPresignedGetUrl("message-media", MEDIA_KEY, {
				expiresInSeconds: 600,
				signingWindowSeconds: 150,
				now: new Date(iso),
			});
		const a = await sign("2026-11-16T10:00:10Z");
		const b = await sign("2026-11-16T10:02:20Z");
		const c = await sign("2026-11-16T10:02:40Z");
		expect(a).toBe(b);
		expect(c).not.toBe(a);
		expect(new URL(a).searchParams.get("X-Amz-Date")).toBe("20261116T100000Z");
	});
});

describe("provider fetch URLs (Meta send time)", () => {
	it("defaults to a 60 minute presigned GET and accepts legacy URLs", async () => {
		stubRealS3();
		const url = new URL(
			await getProviderFetchUrl(`${LEGACY}/message-media/${MEDIA_KEY}`),
		);
		expect(url.host).toBe(`${BUCKET}.s3.eu-south-1.amazonaws.com`);
		expect(url.searchParams.get("X-Amz-Expires")).toBe("3600");
		vi.stubEnv("STORAGE_PROVIDER_URL_TTL_SECONDS", "900");
		const shorter = new URL(
			await getProviderFetchUrl({ bucket: "message-media", key: MEDIA_KEY }),
		);
		expect(shorter.searchParams.get("X-Amz-Expires")).toBe("900");
	});

	it("refuses to sign another workspace's object", async () => {
		stubRealS3();
		await expect(
			getProviderFetchUrl(`message-media/${MEDIA_KEY}`, undefined, {
				expectedWorkspaceId: OTHER_WS,
			}),
		).rejects.toThrow(/another scope/);
	});

	it("resolveProviderMediaUrl: flag off unchanged, flag on signed, foreign or external unchanged", async () => {
		stubRealS3();
		const stored = `${LEGACY}/workspace-attachments/attachments/${WS}/c/x.pdf`;
		expect(await resolveProviderMediaUrl(stored, { workspaceId: WS })).toBe(
			stored,
		);
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		const signed = new URL(
			await resolveProviderMediaUrl(stored, { workspaceId: WS }),
		);
		expect(decodeURIComponent(signed.pathname)).toBe(
			`/workspace-attachments/attachments/${WS}/c/x.pdf`,
		);
		expect(
			await resolveProviderMediaUrl(stored, { workspaceId: OTHER_WS }),
		).toBe(stored);
		const external = "https://cdn.example.org/banner.png";
		expect(await resolveProviderMediaUrl(external, { workspaceId: WS })).toBe(
			external,
		);
	});
});

describe("presigned PUT uploads", () => {
	it("signs content-type and content-length so S3 enforces both", async () => {
		stubRealS3();
		const upload = await createPresignedUpload({
			bucket: "workspace-attachments",
			key: `attachments/${WS}/c/x.pdf`,
			contentType: "application/pdf",
			contentLength: 1234,
			maxBytes: 100 * 1024 * 1024,
		});
		const url = new URL(upload.url);
		expect(upload.method).toBe("PUT");
		expect(url.host).toBe(`${BUCKET}.s3.eu-south-1.amazonaws.com`);
		expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe(
			"content-length;content-type;host",
		);
		expect(url.searchParams.get("X-Amz-Expires")).toBe("300");
		expect(upload.headers).toEqual({ "Content-Type": "application/pdf" });
	});

	it("rejects oversize, empty and malformed requests before signing", async () => {
		stubRealS3();
		const base = {
			bucket: "workspace-attachments",
			key: `attachments/${WS}/c/x.pdf`,
			contentType: "application/pdf",
			maxBytes: 1000,
		};
		await expect(
			createPresignedUpload({ ...base, contentLength: 1001 }),
		).rejects.toEqual(new PresignedUploadError("file_too_large"));
		await expect(
			createPresignedUpload({ ...base, contentLength: 0 }),
		).rejects.toEqual(new PresignedUploadError("invalid_content_length"));
		await expect(
			createPresignedUpload({
				...base,
				contentLength: 10,
				contentType: "text/html\r\nx: y",
			}),
		).rejects.toEqual(new PresignedUploadError("invalid_content_type"));
	});
});
