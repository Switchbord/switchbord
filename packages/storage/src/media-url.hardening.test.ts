import { afterEach, describe, expect, it, vi } from "vitest";
import {
	contentDispositionForKey,
	parseMediaRouteUrl,
	parseStorageReference,
	readMediaUrlEnv,
	resolveMediaDisplayUrl,
} from "./media-url";

// BORD-1109 review follow-ups (PR #1605): legacy base variants, route URL
// parsing, env read without zod, and download-only content types.
const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const KEY = `${WS}/2026-07-08/wamid.HBgM-abc123de.jpg`;

const s3Env = {
	STORAGE_DRIVER: "aws_s3" as const,
	STORAGE_REGION: "eu-south-1",
	STORAGE_BUCKET: "sb12-media-test-eu-south-1",
	STORAGE_LEGACY_PUBLIC_URLS:
		"https://minio-legacy.example.up.railway.app,http://minio.railway.internal:9000",
};

describe("legacy bases (D1)", () => {
	it("matches each listed legacy base on both http and https", () => {
		for (const url of [
			`https://minio-legacy.example.up.railway.app/message-media/${KEY}`,
			`http://minio-legacy.example.up.railway.app/message-media/${KEY}`,
			`http://minio.railway.internal:9000/message-media/${KEY}`,
			`https://minio.railway.internal:9000/message-media/${KEY}`,
		]) {
			expect(parseStorageReference(url, s3Env)).toEqual({
				bucket: "message-media",
				key: KEY,
			});
		}
	});

	it("ignores STORAGE_ENDPOINT in aws_s3 mode unless it is listed as legacy", () => {
		const env = {
			...s3Env,
			STORAGE_LEGACY_PUBLIC_URLS: "",
			STORAGE_ENDPOINT: "http://minio.railway.internal:9000",
		};
		expect(
			parseStorageReference(
				`http://minio.railway.internal:9000/message-media/${KEY}`,
				env,
			),
		).toBeNull();
	});
});

describe("route URL parsing", () => {
	const path = `/api/media/workspace-assets/assets/${WS}/a%23b.png`;
	const ref = { bucket: "workspace-assets", key: `assets/${WS}/a#b.png` };

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("parses relative /api/media URLs and absolute ones on the app origin", () => {
		vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.switchbord.ai");
		expect(parseMediaRouteUrl(path)).toEqual(ref);
		expect(parseMediaRouteUrl(`https://app.switchbord.ai${path}?x=1`)).toEqual(
			ref,
		);
		expect(
			parseMediaRouteUrl(
				`https://preview.example.test${path}`,
				"https://preview.example.test/ignored-path",
			),
		).toEqual(ref);
		expect(parseMediaRouteUrl("https://cdn.example.org/a.png")).toBeNull();
		expect(parseMediaRouteUrl("")).toBeNull();
	});

	it("ignores the /api/media path on any other origin (PR #1618 review N3)", () => {
		vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.switchbord.ai");
		for (const url of [
			`https://cdn.example.org${path}`,
			`//cdn.example.org${path}`,
			`/\\cdn.example.org${path}`,
			`http://app.switchbord.ai${path}`,
			`https://app.switchbord.ai.example.org${path}`,
		]) {
			expect(parseMediaRouteUrl(url)).toBeNull();
		}
		// No app origin configured: only relative route URLs are ours.
		vi.stubEnv("NEXT_PUBLIC_APP_URL", "");
		expect(parseMediaRouteUrl(`https://app.switchbord.ai${path}`)).toBeNull();
		expect(parseMediaRouteUrl(path)).toEqual(ref);
	});
});

describe("readMediaUrlEnv", () => {
	it("reads trimmed values and drops unknown drivers", () => {
		expect(
			readMediaUrlEnv({
				STORAGE_DRIVER: " aws_s3 ",
				STORAGE_BUCKET: " b ",
				STORAGE_PUBLIC_URL: "",
			}),
		).toMatchObject({
			STORAGE_DRIVER: "aws_s3",
			STORAGE_BUCKET: "b",
			STORAGE_PUBLIC_URL: undefined,
		});
		expect(readMediaUrlEnv({ STORAGE_DRIVER: "minio" }).STORAGE_DRIVER).toBe(
			undefined,
		);
	});

	it("display mapping works from process env alone (no zod parse)", () => {
		const processEnv = {
			STORAGE_PRIVATE_MEDIA: "true",
			STORAGE_DRIVER: "aws_s3",
			STORAGE_REGION: "eu-south-1",
			STORAGE_BUCKET: "sb12-media-test-eu-south-1",
			STORAGE_LEGACY_PUBLIC_URLS: "https://minio-legacy.example.up.railway.app",
			// Invalid for zod's url(); irrelevant to the mapping.
			STORAGE_ENDPOINT: "not a url",
		};
		expect(
			resolveMediaDisplayUrl(
				`https://minio-legacy.example.up.railway.app/message-media/${KEY}`,
				{ processEnv },
			),
		).toBe(`/api/media/message-media/${KEY}`);
	});
});

describe("contentDispositionForKey (N10)", () => {
	it("keeps media and PDFs inline and downloads everything else", () => {
		expect(contentDispositionForKey(KEY)).toBeUndefined();
		expect(
			contentDispositionForKey(`attachments/${WS}/c/x.PDF`),
		).toBeUndefined();
		expect(contentDispositionForKey(`${WS}/d/voice.ogg`)).toBeUndefined();
		expect(contentDispositionForKey(`attachments/${WS}/c/page.html`)).toBe(
			"attachment",
		);
		expect(contentDispositionForKey(`assets/${WS}/logo.svg`)).toBe(
			"attachment",
		);
		expect(contentDispositionForKey(`attachments/${WS}/c/noext`)).toBe(
			"attachment",
		);
	});
});
