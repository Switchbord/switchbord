// BORD-1109: the realtime inbound broadcast carries the same client-facing
// media URL as the HTTP message mapper (mapMessageRow), in both flag states.
import { afterEach, describe, expect, it, vi } from "vitest";
import { mapMessageRow } from "../conversations";
import { buildScopedInboundMessagePayload } from "../webhook";

const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const BUCKET = "sb12-media-test-eu-south-1";
const LEGACY = "https://minio-legacy.example.up.railway.app";
const KEY = `${WS}/2026-11-17/wamid.HBgM-abc123de.jpg`;
const S3_KEY = `message-media/${KEY}`;
const CANONICAL_URL = `https://${BUCKET}.s3.eu-south-1.amazonaws.com/${S3_KEY}`;
const LEGACY_URL = `${LEGACY}/${S3_KEY}`;
const ROUTE_PATH = `/api/media/${S3_KEY}`;

const inboundRow = (overrides: Record<string, unknown> = {}) =>
	({
		id: "message-1",
		workspace_id: WS,
		conversation_id: "conv-1",
		channel_id: "ch-1",
		contact_id: "contact-1",
		direction: "inbound",
		status: "delivered",
		send_mode: "freeform",
		author_label: "Customer",
		body: "[image]",
		created_at: "2026-11-17T09:00:00.000Z",
		provider_message_id: "wamid.image",
		template_name: null,
		error_code: null,
		payload: { messageType: "image" },
		media_type: "image",
		media_url: CANONICAL_URL,
		media_s3_key: S3_KEY,
		media_mime_type: "image/jpeg",
		media_caption: null,
		media_filename: null,
		media_size_bytes: 1024,
		...overrides,
	}) as never;

const stubS3Env = (privateMedia: boolean) => {
	vi.stubEnv("STORAGE_DRIVER", "aws_s3");
	vi.stubEnv("STORAGE_REGION", "eu-south-1");
	vi.stubEnv("STORAGE_BUCKET", BUCKET);
	vi.stubEnv("STORAGE_ENDPOINT", "");
	vi.stubEnv("STORAGE_PUBLIC_URL", "");
	vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", LEGACY);
	vi.stubEnv("STORAGE_PRIVATE_MEDIA", privateMedia ? "true" : "false");
};

const broadcastUrl = (row: never) =>
	buildScopedInboundMessagePayload("evt-1", row).mediaUrl;
const httpUrl = (row: never) => mapMessageRow(row).media?.url ?? null;

afterEach(() => {
	vi.unstubAllEnvs();
});

const cases = [
	["canonical S3 URL + media_s3_key", {}],
	["canonical S3 URL, no media_s3_key", { media_s3_key: null }],
	["legacy MinIO URL + media_s3_key", { media_url: LEGACY_URL }],
	[
		"legacy MinIO URL, no media_s3_key",
		{ media_url: LEGACY_URL, media_s3_key: null },
	],
	["media_s3_key only", { media_url: null }],
	[
		"external URL",
		{ media_url: "https://cdn.example.org/a.jpg", media_s3_key: null },
	],
	["no media", { media_type: null, media_url: null, media_s3_key: null }],
] as const;

describe("inbound realtime broadcast media URL (BORD-1109)", () => {
	it.each(
		cases,
	)("flag off, %s: equals the HTTP mapper and the stored URL", (_label, overrides) => {
		stubS3Env(false);
		const row = inboundRow(overrides);
		expect(broadcastUrl(row)).toBe(httpUrl(row) ?? null);
		const stored = (row as { media_url: string | null }).media_url;
		expect(broadcastUrl(row)).toBe(stored);
	});

	it.each(cases)("flag on, %s: equals the HTTP mapper", (_label, overrides) => {
		stubS3Env(true);
		const row = inboundRow(overrides);
		expect(broadcastUrl(row)).toBe(httpUrl(row));
	});

	it("flag on: new private-S3 and legacy MinIO media broadcast the /api/media route", () => {
		stubS3Env(true);
		expect(broadcastUrl(inboundRow())).toBe(ROUTE_PATH);
		expect(broadcastUrl(inboundRow({ media_url: LEGACY_URL }))).toBe(
			ROUTE_PATH,
		);
		expect(broadcastUrl(inboundRow({ media_url: null }))).toBe(ROUTE_PATH);
	});

	it("flag off: legacy MinIO and canonical URLs are broadcast unchanged", () => {
		stubS3Env(false);
		expect(broadcastUrl(inboundRow({ media_url: LEGACY_URL }))).toBe(
			LEGACY_URL,
		);
		expect(broadcastUrl(inboundRow())).toBe(CANONICAL_URL);
		expect(broadcastUrl(inboundRow({ media_url: null }))).toBeNull();
	});
});
