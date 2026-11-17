// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// BORD-1109: STORAGE_PRIVATE_MEDIA=true serves stored header images through a
// presigned redirect instead of buffering bytes or 307ing to a public URL.
const authMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const downloadFileMock = vi.hoisted(() => vi.fn());
const createPresignedGetUrlMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("@repo/database", () => ({
	createAdminClient: createAdminClientMock,
	resolveChannelAccessToken: vi.fn(),
	uploadIncomingMedia: vi.fn(),
}));
vi.mock("@repo/whatsapp", () => ({ resolveProviderApiVersion: () => "v21.0" }));
vi.mock("@repo/storage", () => ({
	downloadFile: downloadFileMock,
	createPresignedGetUrl: createPresignedGetUrlMock,
	keys: () => ({}),
	resolveMediaUrlTtlSeconds: () => 600,
	buildMediaCachePolicy: (ttlSeconds: number) => ({
		ttlSeconds,
		signingWindowSeconds: 150,
		redirectCacheControl: "private, max-age=150",
		objectCacheControl: `private, max-age=${ttlSeconds}`,
	}),
}));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));

import { GET } from "./route";

const MESSAGE_ID = "11111111-1111-4111-8111-111111111111";
const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const OTHER_WS = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const LEGACY = "https://minio-legacy.example.up.railway.app";

const adminReturning = (row: Record<string, unknown>) => {
	const builder = {
		select: vi.fn(() => builder),
		eq: vi.fn(() => builder),
		maybeSingle: vi.fn(async () => ({ data: row, error: null })),
	};
	return { from: vi.fn(() => builder) };
};

const templateRow = (overrides: Record<string, unknown>) => ({
	id: MESSAGE_ID,
	workspace_id: WS,
	channel_id: "channel-1",
	direction: "outbound",
	send_mode: "template",
	payload: {},
	media_type: "image",
	media_mime_type: "image/jpeg",
	...overrides,
});

const call = () =>
	GET(new Request(`http://localhost/api/inbox/messages/${MESSAGE_ID}/x`), {
		params: Promise.resolve({ messageId: MESSAGE_ID }),
	});

describe("GET template-header-image with STORAGE_PRIVATE_MEDIA=true", () => {
	beforeEach(() => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		vi.stubEnv("STORAGE_DRIVER", "aws_s3");
		vi.stubEnv("STORAGE_REGION", "eu-south-1");
		vi.stubEnv("STORAGE_BUCKET", "sb12-media-test-eu-south-1");
		vi.stubEnv("STORAGE_ENDPOINT", "");
		vi.stubEnv("STORAGE_PUBLIC_URL", "");
		vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", LEGACY);
		for (const mock of [
			authMock,
			createAdminClientMock,
			resolveAccessMock,
			downloadFileMock,
			createPresignedGetUrlMock,
		]) {
			mock.mockReset();
		}
		authMock.mockResolvedValue({
			userId: "user-1",
			user: { email: "op@example.com", email_confirmed_at: "now" },
		});
		resolveAccessMock.mockResolvedValue({
			status: "active",
			workspace: { id: WS },
		});
		createPresignedGetUrlMock.mockResolvedValue(
			"https://sb12-media-test-eu-south-1.s3.eu-south-1.amazonaws.com/signed",
		);
	});

	afterEach(() => {
		vi.unstubAllEnvs();
	});

	it("redirects a media_s3_key cache hit to a presigned GET without downloading", async () => {
		createAdminClientMock.mockReturnValue(
			adminReturning(
				templateRow({
					media_url: `${LEGACY}/message-media/${WS}/2026-07-08/h.jpg`,
					media_s3_key: `message-media/${WS}/2026-07-08/h.jpg`,
				}),
			),
		);
		const response = await call();
		expect(response.status).toBe(302);
		expect(response.headers.get("Location")).toContain("/signed");
		expect(response.headers.get("Cache-Control")).toBe("private, max-age=150");
		expect(createPresignedGetUrlMock).toHaveBeenCalledWith(
			"message-media",
			`${WS}/2026-07-08/h.jpg`,
			expect.objectContaining({
				expiresInSeconds: 600,
				responseCacheControl: "private, max-age=600",
			}),
		);
		expect(downloadFileMock).not.toHaveBeenCalled();
	});

	it("maps a legacy media_url to the presigned redirect, but never another workspace's object", async () => {
		createAdminClientMock.mockReturnValue(
			adminReturning(
				templateRow({
					media_url: `${LEGACY}/workspace-assets/assets/${WS}/hero.jpg`,
				}),
			),
		);
		const own = await call();
		expect(own.status).toBe(302);
		expect(createPresignedGetUrlMock).toHaveBeenCalledWith(
			"workspace-assets",
			`assets/${WS}/hero.jpg`,
			expect.anything(),
		);

		createPresignedGetUrlMock.mockClear();
		const foreignUrl = `${LEGACY}/workspace-assets/assets/${OTHER_WS}/hero.jpg`;
		createAdminClientMock.mockReturnValue(
			adminReturning(templateRow({ media_url: foreignUrl })),
		);
		const foreign = await call();
		expect(foreign.status).toBe(307);
		expect(foreign.headers.get("Location")).toBe(foreignUrl);
		expect(createPresignedGetUrlMock).not.toHaveBeenCalled();
	});
});
