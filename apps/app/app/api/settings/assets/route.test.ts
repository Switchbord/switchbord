import { beforeEach, describe, expect, it, vi } from "vitest";

const requireSettingsAccessMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const uploadFileMock = vi.hoisted(() => vi.fn());
const processImageMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireSettingsAccess: requireSettingsAccessMock,
	requireWorkspaceSettingsAccess: requireSettingsAccessMock,
}));

vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
}));

vi.mock("@repo/storage", () => ({
	IMAGE_SIZES: {
		asset: { width: 1600, height: 1600 },
		thumb: { width: 320, height: 320 },
	},
	MAX_FILE_SIZES: { "image/jpeg": 5 * 1024 * 1024 },
	isAllowedType: (contentType: string) => contentType === "image/jpeg",
	isImageType: (contentType: string) => contentType.startsWith("image/"),
	processImage: processImageMock,
	uploadFile: uploadFileMock,
	// BORD-999: assets route resolves the logical bucket via env helper.
	resolveAssetsBucket: () => "workspace-assets",
	DEFAULT_ASSETS_BUCKET: "workspace-assets",
}));

vi.mock("node:crypto", async () => {
	const actual =
		await vi.importActual<typeof import("node:crypto")>("node:crypto");
	return {
		...actual,
		createHash: () => ({
			update: () => ({ digest: () => "abcdef1234567890" }),
		}),
		randomUUID: () => "asset-123",
	};
});

import { POST } from "./route";

describe("POST /api/settings/assets", () => {
	beforeEach(() => {
		requireSettingsAccessMock.mockReset();
		createAdminClientMock.mockReset();
		uploadFileMock.mockReset();
		processImageMock.mockReset();
	});

	it("uploads image assets to the durable workspace-assets bucket and records them", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "user-1",
		});

		processImageMock
			.mockResolvedValueOnce({
				buffer: Buffer.from("asset-image"),
				contentType: "image/jpeg",
				ext: "jpeg",
			})
			.mockResolvedValueOnce({
				buffer: Buffer.from("thumb-image"),
				contentType: "image/jpeg",
				ext: "jpeg",
			});

		uploadFileMock
			.mockResolvedValueOnce(
				"https://cdn.example/workspace-assets/assets/ws-1/asset-123-thumb.jpeg",
			)
			.mockResolvedValueOnce(
				"https://cdn.example/workspace-assets/assets/ws-1/Futura1-abcdef123456-asset-123.jpeg",
			);

		const insertMock = vi.fn().mockResolvedValue({ error: null });
		createAdminClientMock.mockReturnValue({
			from: () => ({ insert: insertMock }),
		});

		const file = new File([new Uint8Array([1, 2, 3])], "Futura1.jpeg", {
			type: "image/jpeg",
		});
		const request = new Request("http://localhost/api/settings/assets", {
			method: "POST",
		});
		vi.spyOn(request, "formData").mockResolvedValue({
			get: (key: string) => (key === "file" ? file : null),
		} as FormData);

		const response = await POST(request);

		expect(response.status).toBe(200);
		expect(uploadFileMock.mock.calls[0][0]).toBe("workspace-assets");
		expect(uploadFileMock.mock.calls[0][1]).toMatch(
			/^assets\/ws-1\/.+-thumb\.jpeg$/,
		);
		expect(uploadFileMock.mock.calls[0][2]).toEqual(Buffer.from("thumb-image"));
		expect(uploadFileMock.mock.calls[0][3]).toBe("image/jpeg");
		expect(uploadFileMock.mock.calls[1][0]).toBe("workspace-assets");
		expect(uploadFileMock.mock.calls[1][1]).toMatch(
			/^assets\/ws-1\/Futura1-[a-f0-9]{12}-.+\.jpeg$/,
		);
		expect(uploadFileMock.mock.calls[1][2]).toEqual(Buffer.from("asset-image"));
		expect(uploadFileMock.mock.calls[1][3]).toBe("image/jpeg");
		expect(insertMock).toHaveBeenCalledWith(
			expect.objectContaining({
				workspace_id: "ws-1",
				uploaded_by: "user-1",
				bucket: "workspace-assets",
				storage_key: expect.stringMatching(
					/^assets\/ws-1\/Futura1-[a-f0-9]{12}-.+\.jpeg$/,
				),
				public_url:
					"https://cdn.example/workspace-assets/assets/ws-1/Futura1-abcdef123456-asset-123.jpeg",
				thumb_url:
					"https://cdn.example/workspace-assets/assets/ws-1/asset-123-thumb.jpeg",
				asset_type: "image",
			}),
		);
	});

	it("fails instead of returning an orphaned storage object when the asset row insert fails", async () => {
		requireSettingsAccessMock.mockResolvedValue({
			workspaceId: "ws-1",
			userId: "user-1",
		});
		processImageMock
			.mockResolvedValueOnce({
				buffer: Buffer.from("asset-image"),
				contentType: "image/jpeg",
				ext: "jpeg",
			})
			.mockResolvedValueOnce({
				buffer: Buffer.from("thumb-image"),
				contentType: "image/jpeg",
				ext: "jpeg",
			});
		uploadFileMock.mockResolvedValue("https://cdn.example/asset.jpeg");

		const insertMock = vi.fn().mockResolvedValue({
			error: new Error("db insert failed"),
		});
		createAdminClientMock.mockReturnValue({
			from: () => ({ insert: insertMock }),
		});

		const file = new File([new Uint8Array([1, 2, 3])], "Futura1.jpeg", {
			type: "image/jpeg",
		});
		const request = new Request("http://localhost/api/settings/assets", {
			method: "POST",
		});
		vi.spyOn(request, "formData").mockResolvedValue({
			get: (key: string) => (key === "file" ? file : null),
		} as FormData);

		const response = await POST(request);

		expect(response.status).toBe(500);
		expect(await response.json()).toEqual({ error: "upload_failed" });
	});
});
