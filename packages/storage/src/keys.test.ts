import { describe, expect, it } from "vitest";
import {
	DEFAULT_ASSETS_BUCKET,
	DEFAULT_ATTACHMENTS_BUCKET,
	DEFAULT_MEDIA_BUCKET,
	resolveAssetsBucket,
	resolveAttachmentsBucket,
	resolveForcePathStyle,
	resolveMediaBucket,
	STORAGE_DRIVERS,
} from "./keys";

describe("@repo/storage keys (BORD-999 driver matrix)", () => {
	it("exports the supported driver list", () => {
		expect(STORAGE_DRIVERS).toEqual(["s3_compatible", "vercel_blob", "aws_s3"]);
	});

	it("defaults logical bucket names when env overrides are absent", () => {
		expect(resolveMediaBucket({} as never)).toBe(DEFAULT_MEDIA_BUCKET);
		expect(resolveAssetsBucket({} as never)).toBe(DEFAULT_ASSETS_BUCKET);
		expect(resolveAttachmentsBucket({} as never)).toBe(
			DEFAULT_ATTACHMENTS_BUCKET,
		);
	});

	it("honours bucket env overrides", () => {
		const env = {
			STORAGE_BUCKET_MEDIA: "my-media",
			STORAGE_BUCKET_ASSETS: "my-assets",
			STORAGE_BUCKET_ATTACHMENTS: "my-attachments",
		} as never;
		expect(resolveMediaBucket(env)).toBe("my-media");
		expect(resolveAssetsBucket(env)).toBe("my-assets");
		expect(resolveAttachmentsBucket(env)).toBe("my-attachments");
	});

	it("uses path-style by default except for aws_s3 unless overridden", () => {
		expect(
			resolveForcePathStyle({ STORAGE_DRIVER: "s3_compatible" } as never),
		).toBe(true);
		expect(resolveForcePathStyle({ STORAGE_DRIVER: "aws_s3" } as never)).toBe(
			false,
		);
		expect(
			resolveForcePathStyle({
				STORAGE_DRIVER: "aws_s3",
				STORAGE_FORCE_PATH_STYLE: "true",
			} as never),
		).toBe(true);
	});
});
