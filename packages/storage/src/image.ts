// Image processing — resize and convert to WebP before upload
// Sharp is loaded dynamically to avoid SSR issues

export type ImageSize = { width: number; height: number };

export const IMAGE_SIZES = {
	logo: { width: 512, height: 512 },
	logoThumb: { width: 64, height: 64 },
	asset: { width: 2048, height: 2048 }, // max, preserves aspect ratio
	thumb: { width: 256, height: 256 },
} as const;

export async function processImage(
	buffer: Buffer,
	options: {
		width: number;
		height: number;
		fit?: "cover" | "contain" | "inside";
		format?: "webp" | "jpeg" | "png";
	},
): Promise<{ buffer: Buffer; contentType: string; ext: string }> {
	const sharp = (await import("sharp")).default;
	const format = options.format ?? "webp";
	const processed = await sharp(buffer)
		.resize(options.width, options.height, {
			fit: options.fit ?? "inside",
			withoutEnlargement: true,
		})
		[format]({
			quality: 85,
		})
		.toBuffer();

	return {
		buffer: processed,
		contentType: `image/${format}`,
		ext: format,
	};
}

export function isImageType(contentType: string): boolean {
	return contentType.startsWith("image/");
}

export function isAllowedType(contentType: string): boolean {
	const allowed = [
		"image/jpeg",
		"image/png",
		"image/webp",
		"image/gif",
		"application/pdf",
		"video/mp4",
		"video/quicktime",
	];
	return allowed.includes(contentType);
}

export const MAX_FILE_SIZES: Record<string, number> = {
	"image/jpeg": 5 * 1024 * 1024,
	"image/png": 5 * 1024 * 1024,
	"image/webp": 5 * 1024 * 1024,
	"image/gif": 5 * 1024 * 1024,
	"application/pdf": 50 * 1024 * 1024,
	"video/mp4": 50 * 1024 * 1024,
	"video/quicktime": 50 * 1024 * 1024,
};
