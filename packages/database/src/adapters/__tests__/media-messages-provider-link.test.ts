// BORD-1109: the direct media sender (AI tool path, media-messages.ts) mints
// the provider link at send time and never sends a stored private link.
import { resetStorageClientForTests } from "@repo/storage";
import { buildMediaRoutePath } from "@repo/storage/media-url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendMediaMessage } from "../media-messages";
import { createFakeSupabase } from "./support/fake-supabase";

const state = vi.hoisted(() => ({ admin: null as unknown }));
vi.mock("../../admin-client", () => ({
	createAdminClient: () => state.admin,
}));
vi.mock("../provider-accounts", async (importOriginal) => ({
	...(await importOriginal<typeof import("../provider-accounts")>()),
	resolveChannelAccessToken: vi.fn(async () => "test-token"),
}));

const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const BUCKET = "sb12-media-test-eu-south-1";
const LEGACY = "https://minio-legacy.example.up.railway.app";
const KEY = `attachments/${WS}/conv-1/photo.jpg`;
const ROUTE_URL = `https://app.example.test${buildMediaRoutePath({
	bucket: "workspace-attachments",
	key: KEY,
})}`;
const LEGACY_URL = `${LEGACY}/workspace-attachments/${KEY}`;
const CANONICAL_URL = `https://${BUCKET}.s3.eu-south-1.amazonaws.com/workspace-attachments/${KEY}`;

const stubRealS3 = (privateMedia: boolean) => {
	vi.stubEnv("STORAGE_DRIVER", "aws_s3");
	vi.stubEnv("STORAGE_REGION", "eu-south-1");
	vi.stubEnv("STORAGE_BUCKET", BUCKET);
	vi.stubEnv("STORAGE_ACCESS_KEY", "test-access-key-id");
	vi.stubEnv("STORAGE_SECRET_KEY", "test-secret-value");
	vi.stubEnv("STORAGE_ENDPOINT", "");
	vi.stubEnv("STORAGE_PUBLIC_URL", "");
	vi.stubEnv("STORAGE_FORCE_PATH_STYLE", "");
	vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", LEGACY);
	vi.stubEnv("STORAGE_PRIVATE_MEDIA", privateMedia ? "true" : "false");
	vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://app.example.test");
};

const posts: Array<Record<string, unknown>> = [];
const fetchImpl = vi.fn(async (_url: string, init: { body?: string }) => {
	posts.push(JSON.parse(String(init.body)));
	return new Response(
		JSON.stringify({
			messaging_product: "whatsapp",
			contacts: [{ input: "15550001111", wa_id: "15550001111" }],
			messages: [{ id: "wamid.direct-1" }],
		}),
		{ status: 200 },
	);
});

const imageLink = () => (posts[0]?.image as { link: string } | undefined)?.link;

describe("media-messages sendMediaMessage — provider media links (BORD-1109)", () => {
	beforeEach(() => {
		posts.length = 0;
		fetchImpl.mockClear();
		resetStorageClientForTests();
		vi.stubGlobal("fetch", fetchImpl);
		state.admin = createFakeSupabase({
			channels: [
				{
					id: "ch-1",
					workspace_id: WS,
					provider: "meta_whatsapp_cloud",
					is_active: true,
					phone_number_id: "pn-1",
					created_at: "2026-11-17T08:00:00.000Z",
				},
			],
		}).admin;
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		resetStorageClientForTests();
	});

	it("flag off: an /api/media route URL is presigned", async () => {
		stubRealS3(false);
		const result = await sendMediaMessage(
			WS,
			"15550001111",
			"image",
			ROUTE_URL,
		);
		expect(result).toMatchObject({ success: true });
		const link = new URL(String(imageLink()));
		expect(link.host).toBe(`${BUCKET}.s3.eu-south-1.amazonaws.com`);
		expect(decodeURIComponent(link.pathname)).toBe(
			`/workspace-attachments/${KEY}`,
		);
		expect(link.searchParams.get("X-Amz-Expires")).toBe("3600");
	});

	it("flag on: a canonical private-S3 URL is presigned", async () => {
		stubRealS3(true);
		await sendMediaMessage(WS, "15550001111", "image", CANONICAL_URL, "Hi");
		expect(
			new URL(String(imageLink())).searchParams.get("X-Amz-Signature"),
		).toBeTruthy();
		expect((posts[0]?.image as { caption?: string }).caption).toBe("Hi");
	});

	it("flag off: legacy MinIO and external URLs are sent unchanged", async () => {
		stubRealS3(false);
		await sendMediaMessage(WS, "15550001111", "image", LEGACY_URL);
		await sendMediaMessage(
			WS,
			"15550001111",
			"image",
			"https://cdn.example.org/a.jpg",
		);
		expect(posts.map((post) => (post.image as { link: string }).link)).toEqual([
			LEGACY_URL,
			"https://cdn.example.org/a.jpg",
		]);
	});

	it("a presign failure fails the send without a POST", async () => {
		stubRealS3(true);
		vi.stubEnv("STORAGE_REGION", "");
		const result = await sendMediaMessage(
			WS,
			"15550001111",
			"image",
			ROUTE_URL,
		);
		expect(result.success).toBe(false);
		expect(result.error).toContain("media_link_presign_failed");
		expect(fetchImpl).not.toHaveBeenCalled();
	});
});
