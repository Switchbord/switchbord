import { describe, expect, it } from "vitest";
import {
	extractFilesFromClipboard,
	gateAttachmentFiles,
	MAX_ATTACHMENTS,
	screenshotFilename,
} from "./attachment-adapter";

describe("screenshotFilename", () => {
	it("formats as screenshot-YYYYMMDD-HHMMSS.ext", () => {
		const fn = screenshotFilename("image/png", new Date("2026-04-22T18:20:30"));
		expect(fn).toMatch(/^screenshot-20260422-\d{6}\.png$/);
	});
	it("handles jpeg / webp / gif extensions", () => {
		const now = new Date("2026-04-22T18:20:30");
		expect(screenshotFilename("image/jpeg", now)).toMatch(/\.jpg$/);
		expect(screenshotFilename("image/webp", now)).toMatch(/\.webp$/);
		expect(screenshotFilename("image/gif", now)).toMatch(/\.gif$/);
	});
	it("falls back for unknown mime", () => {
		expect(
			screenshotFilename("image/svg+xml", new Date("2026-04-22T18:20:30")),
		).toMatch(/\.svg\+xml$/);
	});
});

describe("extractFilesFromClipboard", () => {
	const makeItem = (kind: string, file: File | null): DataTransferItem =>
		({
			kind,
			type: file?.type ?? "",
			getAsFile: () => file,
			getAsString: () => {},
		}) as unknown as DataTransferItem;

	it("returns [] for null/empty", () => {
		expect(extractFilesFromClipboard(null)).toEqual([]);
	});

	it("extracts files and renames defaults to screenshot-style", () => {
		const blob = new File([new Uint8Array([1, 2, 3])], "image.png", {
			type: "image/png",
		});
		const items = {
			length: 1,
			0: makeItem("file", blob),
			[Symbol.iterator]() {
				const i = 0;
				return {
					next: (): IteratorResult<DataTransferItem> =>
						i < 1
							? { value: makeItem("file", blob), done: false }
							: { value: undefined as unknown as DataTransferItem, done: true },
				};
			},
		} as unknown as DataTransferItemList;
		const out = extractFilesFromClipboard(
			items,
			new Date("2026-04-22T18:20:30"),
		);
		expect(out).toHaveLength(1);
		expect(out[0].name).toMatch(/^screenshot-20260422-\d{6}\.png$/);
	});

	it("skips non-file items", () => {
		const text = makeItem("string", null);
		const items = {
			length: 1,
			0: text,
		} as unknown as DataTransferItemList;
		expect(extractFilesFromClipboard(items)).toEqual([]);
	});
});

describe("gateAttachmentFiles", () => {
	const mkFile = (name: string, size: number, type: string) => {
		const blob = new Blob([new Uint8Array(size)], { type });
		return new File([blob], name, { type });
	};

	it("rejects files exceeding the image size limit", () => {
		const big = mkFile("huge.png", 10 * 1024 * 1024, "image/png");
		const small = mkFile("ok.png", 1024, "image/png");
		const result = gateAttachmentFiles([big, small], 0);
		expect(result.accepted).toHaveLength(1);
		expect(result.rejected).toHaveLength(1);
		expect(result.rejected[0].reason).toBe("file_too_large");
	});

	it("stops accepting once MAX_ATTACHMENTS reached", () => {
		const files = Array.from({ length: 15 }, (_, i) =>
			mkFile(`f${i}.png`, 1024, "image/png"),
		);
		const result = gateAttachmentFiles(files, 0);
		expect(result.accepted).toHaveLength(MAX_ATTACHMENTS);
		expect(result.rejected).toHaveLength(5);
		expect(result.rejected.every((r) => r.reason === "max_attachments")).toBe(
			true,
		);
	});

	it("honours pre-existing count via the `current` arg", () => {
		const files = [
			mkFile("a.png", 1024, "image/png"),
			mkFile("b.png", 1024, "image/png"),
		];
		const result = gateAttachmentFiles(files, MAX_ATTACHMENTS - 1);
		expect(result.accepted).toHaveLength(1);
		expect(result.rejected).toHaveLength(1);
	});
});
