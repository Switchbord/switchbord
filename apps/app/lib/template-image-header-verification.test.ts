import { beforeEach, describe, expect, it, vi } from "vitest";

const createAdminClientMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
}));

import {
	imageHeaderReferencesFromComponents,
	verifyWorkspaceImageHeaderLinks,
} from "./template-image-header-verification";

const VALID_LINK =
	"https://example.supabase.co/storage/v1/object/public/workspace-assets/ws-1/hero.png";
const STORAGE_KEY = "ws-1/hero.png";

const buildSupabaseMock = (
	rows: ReadonlyArray<{
		bucket?: string;
		storage_key?: string;
		public_url?: string;
		content_type?: string;
	}>,
) => {
	const builder = {
		select: vi.fn(() => builder),
		eq: vi.fn(() => builder),
		in: vi.fn(() => Promise.resolve({ data: rows, error: null })),
	};
	createAdminClientMock.mockReturnValue({
		from: vi.fn(() => builder),
	});
	return builder;
};

describe("imageHeaderReferencesFromComponents", () => {
	it("returns empty references when components is undefined", () => {
		expect(imageHeaderReferencesFromComponents(undefined)).toEqual({
			links: [],
			mediaIds: [],
		});
	});

	it("collects link and id image references from header components only", () => {
		const refs = imageHeaderReferencesFromComponents([
			{
				type: "header",
				parameters: [
					{ type: "image", image: { link: "https://a.example/x.png" } },
					{ type: "image", image: { id: "media-123" } },
					{ type: "text", text: "ignored" },
				],
			},
			{
				type: "body",
				parameters: [
					{ type: "image", image: { link: "https://b.example/ignored.png" } },
				],
			},
		] as never);
		expect(refs.links).toEqual(["https://a.example/x.png"]);
		expect(refs.mediaIds).toEqual(["media-123"]);
	});
});

describe("verifyWorkspaceImageHeaderLinks", () => {
	beforeEach(() => {
		createAdminClientMock.mockReset();
	});

	it("is a no-op when components is undefined", async () => {
		await expect(
			verifyWorkspaceImageHeaderLinks({
				workspaceId: "ws-1",
				components: undefined,
			}),
		).resolves.toBeUndefined();
		expect(createAdminClientMock).not.toHaveBeenCalled();
	});

	it("is a no-op when there are no image header parameters", async () => {
		await expect(
			verifyWorkspaceImageHeaderLinks({
				workspaceId: "ws-1",
				components: [{ type: "body", parameters: [] }] as never,
			}),
		).resolves.toBeUndefined();
		expect(createAdminClientMock).not.toHaveBeenCalled();
	});

	it("throws image_header_asset_not_found when an image references a Meta media id", async () => {
		await expect(
			verifyWorkspaceImageHeaderLinks({
				workspaceId: "ws-1",
				components: [
					{
						type: "header",
						parameters: [{ type: "image", image: { id: "media-xyz" } }],
					},
				] as never,
			}),
		).rejects.toThrow("image_header_asset_not_found");
		expect(createAdminClientMock).not.toHaveBeenCalled();
	});

	it("throws image_header_asset_not_found when the link does not map to any known bucket path", async () => {
		await expect(
			verifyWorkspaceImageHeaderLinks({
				workspaceId: "ws-1",
				components: [
					{
						type: "header",
						parameters: [
							{
								type: "image",
								image: { link: "https://random.example/x.png" },
							},
						],
					},
				] as never,
			}),
		).rejects.toThrow("image_header_asset_not_found");
	});

	it("succeeds when the link maps to a workspace asset_files row with image/png", async () => {
		buildSupabaseMock([
			{
				bucket: "workspace-assets",
				storage_key: STORAGE_KEY,
				public_url: VALID_LINK,
				content_type: "image/png",
			},
		]);
		await expect(
			verifyWorkspaceImageHeaderLinks({
				workspaceId: "ws-1",
				components: [
					{
						type: "header",
						parameters: [{ type: "image", image: { link: VALID_LINK } }],
					},
				] as never,
			}),
		).resolves.toBeUndefined();
	});

	it("throws image_header_asset_not_found when no matching asset row is returned", async () => {
		buildSupabaseMock([]);
		await expect(
			verifyWorkspaceImageHeaderLinks({
				workspaceId: "ws-1",
				components: [
					{
						type: "header",
						parameters: [{ type: "image", image: { link: VALID_LINK } }],
					},
				] as never,
			}),
		).rejects.toThrow("image_header_asset_not_found");
	});

	it("throws unsupported_image_header_mime when the asset is not JPEG or PNG", async () => {
		buildSupabaseMock([
			{
				bucket: "workspace-assets",
				storage_key: STORAGE_KEY,
				public_url: VALID_LINK,
				content_type: "image/gif",
			},
		]);
		await expect(
			verifyWorkspaceImageHeaderLinks({
				workspaceId: "ws-1",
				components: [
					{
						type: "header",
						parameters: [{ type: "image", image: { link: VALID_LINK } }],
					},
				] as never,
			}),
		).rejects.toThrow("unsupported_image_header_mime");
	});
});
