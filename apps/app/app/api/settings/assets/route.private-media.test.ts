// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// BORD-1109 review blocker (PR #1605): with STORAGE_PRIVATE_MEDIA=true the
// asset library must hand out header URLs that the image-header gate (inbox
// template send + campaign create) accepts. Flag off: JSON unchanged.
const createAdminClientMock = vi.hoisted(() => vi.fn());
const requireAccessMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/database", () => ({ createAdminClient: createAdminClientMock }));
vi.mock("@/lib/settings-auth", () => ({
	requireWorkspaceSettingsAccess: requireAccessMock,
}));
vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));

import { verifyWorkspaceImageHeaderLinks } from "@/lib/template-image-header-verification";
import { GET } from "./route";

const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const ORIGIN = "https://app.switchbord.ai";
const LEGACY = "https://minio-legacy.example.up.railway.app";
const STORAGE_KEY = `assets/${WS}/hero-abcdef123456-asset-1.png`;
// '#' in a stored key (user-supplied extension) breaks URL re-parsing; the
// route URL is built from bucket/storage_key, so it must still pass the gate.
const HASH_KEY = `assets/${WS}/hero-abcdef123456-asset-2.png#v2`;
const STORED_URL = `${LEGACY}/workspace-assets/${STORAGE_KEY}`;
const THUMB_URL = `${LEGACY}/workspace-assets/assets/${WS}/asset-1-thumb.webp`;

const assetRow = {
	id: "asset-1",
	file_name: "hero.png",
	public_url: STORED_URL,
	thumb_url: THUMB_URL,
	content_type: "image/png",
	file_size_bytes: 1234,
	asset_type: "image",
	created_at: "2026-07-08T10:00:00Z",
	bucket: "workspace-assets",
	storage_key: STORAGE_KEY,
};

// One fake that serves both the assets list (awaited builder) and the gate
// lookup (`.in()`), like the Supabase query builder.
const installAdmin = (rows: Array<typeof assetRow> = [assetRow]) => {
	const builder: Record<string, unknown> = {};
	for (const method of ["select", "eq", "order", "limit"]) {
		builder[method] = vi.fn(() => builder);
	}
	builder.in = vi.fn(async () => ({ data: rows, error: null }));
	// biome-ignore lint/suspicious/noThenProperty: supabase query builder is thenable
	builder.then = (resolve: (value: unknown) => unknown) =>
		resolve({ data: rows, error: null });
	createAdminClientMock.mockReturnValue({ from: vi.fn(() => builder) });
};

const listAssets = async () => {
	const response = await GET(new Request(`${ORIGIN}/api/settings/assets`));
	return {
		response,
		text: await response.text(),
	};
};

const gate = (link: string, appOrigin: string | null = ORIGIN) =>
	verifyWorkspaceImageHeaderLinks({
		workspaceId: WS,
		components: undefined,
		additionalLinks: [link],
		appOrigin,
	});

beforeEach(() => {
	vi.stubEnv("STORAGE_DRIVER", "aws_s3");
	vi.stubEnv("STORAGE_REGION", "eu-south-1");
	vi.stubEnv("STORAGE_BUCKET", "sb12-media-test-eu-south-1");
	vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", LEGACY);
	vi.stubEnv("STORAGE_PUBLIC_URL", "");
	vi.stubEnv("STORAGE_ENDPOINT", "");
	requireAccessMock.mockResolvedValue({ workspaceId: WS, userId: "user-1" });
	installAdmin();
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("asset library ↔ image-header gate (BORD-1109)", () => {
	it("flag off: the assets JSON is byte-identical to before (no bucket/storage_key)", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "false");
		const { response, text } = await listAssets();
		expect(response.status).toBe(200);
		const { bucket: _b, storage_key: _k, ...previousShape } = assetRow;
		expect(text).toBe(JSON.stringify({ assets: [previousShape] }));
		await expect(gate(STORED_URL)).resolves.toBeUndefined();
	});

	it("flag on: the URL the library returns passes the gate", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		const { text } = await listAssets();
		const [asset] = (JSON.parse(text) as { assets: (typeof assetRow)[] })
			.assets;
		expect(asset?.public_url).toBe(
			`${ORIGIN}/api/media/workspace-assets/assets/${WS}/hero-abcdef123456-asset-1.png`,
		);
		expect(asset?.thumb_url).toBe(
			`${ORIGIN}/api/media/workspace-assets/assets/${WS}/asset-1-thumb.webp`,
		);
		await expect(gate(asset?.public_url ?? "")).resolves.toBeUndefined();
		// The stored URL keeps working too.
		await expect(gate(STORED_URL)).resolves.toBeUndefined();
	});

	it("flag on: keys with '#' map from bucket/storage_key and pass the gate", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		installAdmin([
			{
				...assetRow,
				id: "asset-2",
				public_url: `${LEGACY}/workspace-assets/${HASH_KEY}`,
				storage_key: HASH_KEY,
			},
		]);
		const { text } = await listAssets();
		const routeUrl = (JSON.parse(text) as { assets: (typeof assetRow)[] })
			.assets[0]?.public_url as string;
		expect(routeUrl).toBe(
			`${ORIGIN}/api/media/workspace-assets/assets/${WS}/hero-abcdef123456-asset-2.png%23v2`,
		);
		await expect(gate(routeUrl)).resolves.toBeUndefined();
	});

	it("rejects route URLs on a foreign origin, without an app origin, or for another key", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		const { text } = await listAssets();
		const routeUrl = (JSON.parse(text) as { assets: (typeof assetRow)[] })
			.assets[0]?.public_url as string;
		const foreign = routeUrl.replace(ORIGIN, "https://evil.example");
		await expect(gate(foreign)).rejects.toThrow("image_header_asset_not_found");
		await expect(gate(routeUrl, null)).rejects.toThrow(
			"image_header_asset_not_found",
		);
		await expect(
			gate(`${ORIGIN}/api/media/workspace-assets/assets/${WS}/other.png`),
		).rejects.toThrow("image_header_asset_not_found");
	});
});
