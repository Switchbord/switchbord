import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	downloadMetaMedia,
	extensionForMimeType,
	MetaMediaDownloadError,
} from "./media";

const makeResponse = (
	body: unknown,
	options: { ok?: boolean; status?: number; binary?: boolean } = {},
): Response => {
	const ok = options.ok ?? true;
	const status = options.status ?? (ok ? 200 : 500);
	if (options.binary) {
		return new Response(body as BodyInit, { status });
	}
	return new Response(JSON.stringify(body), {
		status,
		headers: { "content-type": "application/json" },
	});
};

describe("downloadMetaMedia", () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it("performs the two-step metadata + binary flow", async () => {
		const bytes = new Uint8Array([1, 2, 3, 4, 5]);
		const fetchImpl = vi
			.fn<typeof fetch>()
			// Step 1 — metadata
			.mockResolvedValueOnce(
				makeResponse({
					url: "https://lookaside.fbsbx.com/short-lived?tok=abc",
					mime_type: "image/jpeg",
					sha256: "deadbeef",
					file_size: bytes.byteLength,
					id: "media-123",
				}),
			)
			// Step 2 — binary
			.mockResolvedValueOnce(makeResponse(bytes, { binary: true }));

		const result = await downloadMetaMedia("media-123", "WS_TOKEN", {
			apiVersion: "v25.0",
			fetchImpl,
		});

		expect(result.mimeType).toBe("image/jpeg");
		expect(result.sha256).toBe("deadbeef");
		expect(result.fileSize).toBe(bytes.byteLength);
		expect(Array.from(result.buffer)).toEqual(Array.from(bytes));

		// Assert first call is the metadata GET with Bearer token.
		const firstCall = fetchImpl.mock.calls[0];
		expect(firstCall?.[0]).toBe("https://graph.facebook.com/v25.0/media-123");
		const firstInit = firstCall?.[1] as RequestInit;
		expect((firstInit.headers as Record<string, string>).Authorization).toBe(
			"Bearer WS_TOKEN",
		);

		// Assert second call is the short-lived URL with the same Bearer token.
		const secondCall = fetchImpl.mock.calls[1];
		expect(secondCall?.[0]).toBe(
			"https://lookaside.fbsbx.com/short-lived?tok=abc",
		);
		const secondInit = secondCall?.[1] as RequestInit;
		expect((secondInit.headers as Record<string, string>).Authorization).toBe(
			"Bearer WS_TOKEN",
		);
	});

	it("throws MetaMediaDownloadError on 401 metadata failure", async () => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				makeResponse(
					{ error: { message: "invalid token" } },
					{ ok: false, status: 401 },
				),
			);

		await expect(
			downloadMetaMedia("media-404", "BAD_TOKEN", { fetchImpl }),
		).rejects.toBeInstanceOf(MetaMediaDownloadError);
	});

	it("throws MetaMediaDownloadError on 404 binary failure", async () => {
		const fetchImpl = vi
			.fn<typeof fetch>()
			.mockResolvedValueOnce(
				makeResponse({
					url: "https://lookaside.fbsbx.com/expired",
					mime_type: "image/jpeg",
				}),
			)
			.mockResolvedValueOnce(
				makeResponse("gone", { ok: false, status: 404, binary: true }),
			);

		await expect(
			downloadMetaMedia("expired-id", "WS_TOKEN", { fetchImpl }),
		).rejects.toMatchObject({ stage: "binary", status: 404 });
	});
});

describe("extensionForMimeType", () => {
	it("maps common WhatsApp types", () => {
		expect(extensionForMimeType("image/jpeg")).toBe("jpg");
		expect(extensionForMimeType("image/png")).toBe("png");
		expect(extensionForMimeType("video/mp4")).toBe("mp4");
		expect(extensionForMimeType("audio/ogg")).toBe("ogg");
		expect(extensionForMimeType("application/pdf")).toBe("pdf");
	});

	it("falls back to 'bin' for unknown types", () => {
		expect(extensionForMimeType(undefined)).toBe("bin");
		expect(extensionForMimeType("")).toBe("bin");
		expect(extensionForMimeType("weird/thing;charset=utf-8")).toBe("thing");
	});
});
