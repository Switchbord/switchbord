import { afterEach, describe, expect, it, vi } from "vitest";
import {
	buildMediaRoutePath,
	isPrivateMediaEnabled,
	parseMediaRoutePath,
	parseMediaRouteSegments,
	parseMediaS3Key,
	parseStorageReference,
	resolveMediaDisplayUrl,
	workspaceIdForStorageKey,
} from "./media-url";

const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const LEGACY = "https://minio-legacy.example.up.railway.app";
const MEDIA_KEY = `${WS}/2026-07-08/wamid.HBgM-abc123de.jpg`;

const minioEnv = {
	STORAGE_DRIVER: "s3_compatible" as const,
	STORAGE_PUBLIC_URL: "https://media.example.com",
	STORAGE_ENDPOINT: "http://minio.internal:9000",
	STORAGE_LEGACY_PUBLIC_URLS: `${LEGACY}, https://old.supabase.example/storage/v1/object/public`,
};

const s3Env = {
	STORAGE_DRIVER: "aws_s3" as const,
	STORAGE_REGION: "eu-south-1",
	STORAGE_BUCKET: "sb12-media-test-eu-south-1",
	STORAGE_LEGACY_PUBLIC_URLS: LEGACY,
};

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("legacy URL → key mapping (BORD-1109)", () => {
	it("maps a retired MinIO public URL to its bucket and key", () => {
		expect(
			parseStorageReference(`${LEGACY}/message-media/${MEDIA_KEY}`, s3Env),
		).toEqual({ bucket: "message-media", key: MEDIA_KEY });
	});

	it("maps current public URL, MinIO endpoint and Supabase legacy bases", () => {
		expect(
			parseStorageReference(
				`https://media.example.com/workspace-assets/assets/${WS}/hero.png?v=1`,
				minioEnv,
			),
		).toEqual({ bucket: "workspace-assets", key: `assets/${WS}/hero.png` });
		expect(
			parseStorageReference(
				`http://minio.internal:9000/workspace-logos/${WS}/logo.webp`,
				minioEnv,
			),
		).toEqual({ bucket: "workspace-logos", key: `${WS}/logo.webp` });
		expect(
			parseStorageReference(
				`https://old.supabase.example/storage/v1/object/public/workspace-assets/${WS}/hero.png`,
				minioEnv,
			),
		).toEqual({ bucket: "workspace-assets", key: `${WS}/hero.png` });
	});

	it("maps canonical S3 URLs of the physical bucket (virtual-hosted and path-style)", () => {
		expect(
			parseStorageReference(
				`https://sb12-media-test-eu-south-1.s3.eu-south-1.amazonaws.com/message-media/${MEDIA_KEY}`,
				s3Env,
			),
		).toEqual({ bucket: "message-media", key: MEDIA_KEY });
		expect(
			parseStorageReference(
				`https://s3.eu-south-1.amazonaws.com/sb12-media-test-eu-south-1/message-media/${MEDIA_KEY}`,
				s3Env,
			),
		).toEqual({ bucket: "message-media", key: MEDIA_KEY });
	});

	it("maps media route URLs, host-less legacy paths and bare media_s3_key values", () => {
		const route = buildMediaRoutePath({
			bucket: "message-media",
			key: MEDIA_KEY,
		});
		expect(parseStorageReference(route, s3Env)).toEqual({
			bucket: "message-media",
			key: MEDIA_KEY,
		});
		expect(
			parseStorageReference(`https://app.switchbord.ai${route}`, s3Env),
		).toEqual({ bucket: "message-media", key: MEDIA_KEY });
		expect(parseStorageReference(`/message-media/${MEDIA_KEY}`, s3Env)).toEqual(
			{ bucket: "message-media", key: MEDIA_KEY },
		);
		expect(parseStorageReference(`message-media/${MEDIA_KEY}`, s3Env)).toEqual({
			bucket: "message-media",
			key: MEDIA_KEY,
		});
	});

	it("leaves external and malformed references unmapped", () => {
		expect(
			parseStorageReference(
				"https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1",
				s3Env,
			),
		).toBeNull();
		// Relative paths are not URL-normalised: dot segments are rejected.
		expect(
			parseStorageReference(`/api/media/message-media/${WS}/../x.jpg`, s3Env),
		).toBeNull();
		// Absolute URLs are normalised by the URL parser first; authorisation
		// then runs on the resolved key, which here has no workspace segment.
		const resolved = parseStorageReference(
			`${LEGACY}/message-media/${WS}/%2e%2e/x`,
			s3Env,
		);
		expect(resolved).toEqual({ bucket: "message-media", key: "x" });
		expect(workspaceIdForStorageKey(resolved?.key ?? "")).toBeNull();
		expect(
			parseStorageReference(`contact-imports/${WS}/i/x.csv`, s3Env),
		).toBeNull();
		expect(parseStorageReference("", s3Env)).toBeNull();
	});

	it("round-trips route paths with encoded characters", () => {
		const ref = { bucket: "workspace-assets", key: `assets/${WS}/a b=c.png` };
		const path = buildMediaRoutePath(ref);
		expect(path).toBe(`/api/media/workspace-assets/assets/${WS}/a%20b%3Dc.png`);
		expect(parseMediaRoutePath(path)).toEqual(ref);
		expect(
			parseMediaRouteSegments(["workspace-assets", "assets", WS, "a b=c.png"]),
		).toEqual(ref);
		expect(parseMediaRouteSegments(["message-media"])).toBeNull();
		expect(parseMediaS3Key("message-media/")).toBeNull();
	});
});

describe("workspaceIdForStorageKey", () => {
	it("reads the workspace segment of every server-generated layout", () => {
		expect(workspaceIdForStorageKey(MEDIA_KEY)).toBe(WS);
		expect(workspaceIdForStorageKey(`${WS}/logo.webp`)).toBe(WS);
		expect(workspaceIdForStorageKey(`attachments/${WS}/conv/x.pdf`)).toBe(WS);
		expect(workspaceIdForStorageKey(`assets/${WS}/x.png`)).toBe(WS);
		expect(workspaceIdForStorageKey(`contacts/${WS}/c/avatar.jpg`)).toBe(WS);
	});

	it("denies keys without a workspace segment", () => {
		expect(workspaceIdForStorageKey("photo.jpeg")).toBeNull();
		expect(workspaceIdForStorageKey("ws-1/2026-04-30/x.jpg")).toBeNull();
		expect(workspaceIdForStorageKey(`other/${WS}/x.jpg`)).toBeNull();
	});
});

describe("resolveMediaDisplayUrl (STORAGE_PRIVATE_MEDIA)", () => {
	const legacyUrl = `${LEGACY}/message-media/${MEDIA_KEY}`;

	it("flag off returns the stored URL unchanged without parsing env", () => {
		// An invalid storage env would make keys() throw; flag off must not care.
		vi.stubEnv("STORAGE_ENDPOINT", "not a url");
		expect(isPrivateMediaEnabled()).toBe(false);
		expect(resolveMediaDisplayUrl(legacyUrl)).toBe(legacyUrl);
		expect(
			resolveMediaDisplayUrl(legacyUrl, {
				s3Key: `message-media/${MEDIA_KEY}`,
			}),
		).toBe(legacyUrl);
		expect(resolveMediaDisplayUrl(undefined)).toBeUndefined();
	});

	it("flag on points storage objects at the media route", () => {
		const processEnv = { STORAGE_PRIVATE_MEDIA: "true" };
		expect(resolveMediaDisplayUrl(legacyUrl, { env: s3Env, processEnv })).toBe(
			`/api/media/message-media/${MEDIA_KEY}`,
		);
		expect(
			resolveMediaDisplayUrl("https://anything.example/x.jpg", {
				s3Key: `message-media/${MEDIA_KEY}`,
				env: s3Env,
				processEnv,
			}),
		).toBe(`/api/media/message-media/${MEDIA_KEY}`);
		expect(
			resolveMediaDisplayUrl(legacyUrl, {
				env: s3Env,
				processEnv,
				origin: "https://app.switchbord.ai",
			}),
		).toBe(`https://app.switchbord.ai/api/media/message-media/${MEDIA_KEY}`);
	});

	it("flag on leaves external URLs and non-media buckets alone", () => {
		const processEnv = { STORAGE_PRIVATE_MEDIA: "TRUE" };
		const external = "https://cdn.example.org/banner.png";
		expect(resolveMediaDisplayUrl(external, { env: s3Env, processEnv })).toBe(
			external,
		);
		expect(
			resolveMediaDisplayUrl(`${LEGACY}/contact-imports/${WS}/i/x.csv`, {
				env: s3Env,
				processEnv,
			}),
		).toBe(`${LEGACY}/contact-imports/${WS}/i/x.csv`);
	});
});
