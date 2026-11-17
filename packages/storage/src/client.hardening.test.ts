import { type PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	buildPresignUploadClientConfig,
	buildS3ClientConfig,
	createPresignedGetUrl,
	createPresignedUpload,
	getProviderFetchUrl,
	getPublicUrl,
	resetStorageClientForTests,
	resolveProviderMediaUrl,
	uploadFile,
} from "./client";
import { buildMediaRoutePath } from "./media-url";

// BORD-1109 review follow-ups (PR #1605): checksum-free presigned PUT,
// STORAGE_BUCKET requirement, provider signing scope and route URLs.
const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const OTHER_WS = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const BUCKET = "sb12-media-test-eu-south-1";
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
	vi.stubEnv("STORAGE_PRIVATE_MEDIA", "");
	vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", "");
	vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.switchbord.ai");
};

beforeEach(() => {
	resetStorageClientForTests();
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	resetStorageClientForTests();
});

describe("presigned URL shape", () => {
	it("presigned PUT carries no SDK checksum (WHEN_REQUIRED)", async () => {
		stubRealS3();
		expect(
			buildPresignUploadClientConfig({
				STORAGE_DRIVER: "aws_s3",
				STORAGE_REGION: "eu-south-1",
			} as never).requestChecksumCalculation,
		).toBe("WHEN_REQUIRED");
		const upload = await createPresignedUpload({
			bucket: "workspace-attachments",
			key: `attachments/${WS}/c/x.pdf`,
			contentType: "application/pdf",
			contentLength: 5000,
			maxBytes: 10_000,
		});
		const params = [...new URL(upload.url).searchParams.keys()].map((name) =>
			name.toLowerCase(),
		);
		expect(params.filter((name) => name.includes("checksum"))).toEqual([]);
		expect(new URL(upload.url).searchParams.get("X-Amz-SignedHeaders")).toBe(
			"content-length;content-type;host",
		);
	});

	it("presigned GET signs the host header only, so browsers can follow it", async () => {
		stubRealS3();
		const url = new URL(
			await createPresignedGetUrl("message-media", MEDIA_KEY, {
				expiresInSeconds: 600,
			}),
		);
		expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("host");
	});
});

describe("aws_s3 configuration guards", () => {
	it("requires STORAGE_BUCKET instead of using logical names as global buckets", async () => {
		stubRealS3();
		vi.stubEnv("STORAGE_BUCKET", "");
		const send = vi.spyOn(S3Client.prototype, "send");
		await expect(
			uploadFile("message-media", MEDIA_KEY, Buffer.from("x"), "image/jpeg"),
		).rejects.toThrow(/STORAGE_BUCKET is required/);
		await expect(
			createPresignedGetUrl("message-media", MEDIA_KEY, {
				expiresInSeconds: 600,
			}),
		).rejects.toThrow(/STORAGE_BUCKET is required/);
		expect(() => getPublicUrl("message-media", MEDIA_KEY)).toThrow(
			/STORAGE_BUCKET is required/,
		);
		expect(send).not.toHaveBeenCalled();
	});

	it("ignores a leftover STORAGE_FORCE_PATH_STYLE=true (always virtual-hosted)", () => {
		expect(
			buildS3ClientConfig({
				STORAGE_DRIVER: "aws_s3",
				STORAGE_REGION: "eu-south-1",
				STORAGE_FORCE_PATH_STYLE: "true",
			} as never).forcePathStyle,
		).toBe(false);
	});

	it("stores aws_s3 objects as private; MinIO keeps the public default", async () => {
		stubRealS3();
		const send = vi
			.spyOn(S3Client.prototype, "send")
			.mockResolvedValue({} as never);
		await uploadFile(
			"message-media",
			MEDIA_KEY,
			Buffer.from("x"),
			"image/jpeg",
		);
		await uploadFile(
			"workspace-attachments",
			`contacts/${WS}/c/avatar-1.jpg`,
			Buffer.from("x"),
			"image/jpeg",
			{ cacheControl: "public, max-age=31536000, immutable" },
		);
		const [first, second] = send.mock.calls.map(
			(call) => (call[0] as PutObjectCommand).input,
		);
		expect(first?.CacheControl).toBe("private, max-age=31536000");
		expect(second?.CacheControl).toBe("private, max-age=31536000, immutable");

		resetStorageClientForTests();
		vi.stubEnv("STORAGE_DRIVER", "s3_compatible");
		vi.stubEnv("STORAGE_BUCKET", "");
		vi.stubEnv("STORAGE_ENDPOINT", "http://minio.internal:9000");
		await uploadFile(
			"message-media",
			MEDIA_KEY,
			Buffer.from("x"),
			"image/jpeg",
		);
		const third = (send.mock.calls[2]?.[0] as PutObjectCommand).input;
		expect(third.Bucket).toBe("message-media");
		expect(third.Key).toBe(MEDIA_KEY);
		expect(third.CacheControl).toBe("public, max-age=31536000");
	});
});

describe("provider signing scope", () => {
	it("never signs contact-import CSVs", async () => {
		stubRealS3();
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		await expect(
			getProviderFetchUrl({
				bucket: "contact-imports",
				key: `${WS}/import-1/list.csv`,
			}),
		).rejects.toThrow(/not a media bucket/);
		const csv = `contact-imports/${WS}/import-1/list.csv`;
		expect(
			await resolveProviderMediaUrl("https://x.example/list.csv", {
				workspaceId: WS,
				s3Key: csv,
			}),
		).toBe("https://x.example/list.csv");
	});

	it("presigns same-workspace /api/media URLs even with the flag off", async () => {
		stubRealS3();
		const routePath = buildMediaRoutePath({
			bucket: "workspace-assets",
			key: `assets/${WS}/hero.png`,
		});
		for (const routeUrl of [
			routePath,
			`https://app.switchbord.ai${routePath}`,
		]) {
			const signed = new URL(
				await resolveProviderMediaUrl(routeUrl, { workspaceId: WS }),
			);
			expect(signed.host).toBe(`${BUCKET}.s3.eu-south-1.amazonaws.com`);
			expect(decodeURIComponent(signed.pathname)).toBe(
				`/workspace-assets/assets/${WS}/hero.png`,
			);
			expect(signed.searchParams.get("X-Amz-Expires")).toBe("3600");
		}
		const foreign = `https://app.switchbord.ai${buildMediaRoutePath({
			bucket: "workspace-assets",
			key: `assets/${OTHER_WS}/hero.png`,
		})}`;
		expect(await resolveProviderMediaUrl(foreign, { workspaceId: WS })).toBe(
			foreign,
		);
		// Flag off, non-route storage URL: unchanged (current behaviour).
		const stored = `https://${BUCKET}.s3.eu-south-1.amazonaws.com/workspace-assets/assets/${WS}/hero.png`;
		expect(await resolveProviderMediaUrl(stored, { workspaceId: WS })).toBe(
			stored,
		);
	});

	it("passes an /api/media path on another origin through untouched, flag off and on (PR #1618 review N3)", async () => {
		stubRealS3();
		const routePath = buildMediaRoutePath({
			bucket: "workspace-assets",
			key: `assets/${WS}/hero.png`,
		});
		const external = `https://cdn.example.org${routePath}`;
		for (const flag of ["", "true"]) {
			vi.stubEnv("STORAGE_PRIVATE_MEDIA", flag);
			expect(await resolveProviderMediaUrl(external, { workspaceId: WS })).toBe(
				external,
			);
			// The same object on the app origin is still ours and signed.
			const signed = new URL(
				await resolveProviderMediaUrl(`https://app.switchbord.ai${routePath}`, {
					workspaceId: WS,
				}),
			);
			expect(signed.host).toBe(`${BUCKET}.s3.eu-south-1.amazonaws.com`);
		}
	});
});
