// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// BORD-1109 (PR #1605 review): attachments upload response. Flag off it
// gains only `previewUrl === publicUrl`; flag on previewUrl is the route.
const authMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const resolveAccessMock = vi.hoisted(() => vi.fn());
const uploadFileMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("@repo/database", () => ({ createAdminClient: createAdminClientMock }));
vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: resolveAccessMock,
}));
vi.mock("@repo/storage", async (importOriginal) => ({
	...(await importOriginal<typeof import("@repo/storage")>()),
	uploadFile: uploadFileMock,
}));

import { POST } from "./route";

const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const CONVERSATION_ID = "conv-1";
const PUBLIC_BASE =
	"https://sb12-media-test-eu-south-1.s3.eu-south-1.amazonaws.com";

const installAdmin = () => {
	const rows: Record<string, unknown> = {
		conversations: { id: CONVERSATION_ID, channel_id: "channel-1" },
		channels: { id: "channel-1", provider: "whatsapp_cloud" },
	};
	createAdminClientMock.mockReturnValue({
		from: vi.fn((table: string) => {
			const builder = {
				select: vi.fn(() => builder),
				eq: vi.fn(() => builder),
				maybeSingle: vi.fn(async () => ({ data: rows[table], error: null })),
			};
			return builder;
		}),
	});
};

const upload = () => {
	const form = new FormData();
	form.append(
		"file",
		new File([new Uint8Array([1, 2, 3])], "photo.jpg", { type: "image/jpeg" }),
	);
	return POST(
		new Request(
			`https://app.switchbord.ai/api/inbox/conversations/${CONVERSATION_ID}/attachments`,
			{ method: "POST", body: form },
		),
		{ params: Promise.resolve({ conversationId: CONVERSATION_ID }) },
	);
};

beforeEach(() => {
	authMock.mockResolvedValue({
		userId: "user-1",
		user: { email: "op@example.com", email_confirmed_at: "now" },
	});
	resolveAccessMock.mockResolvedValue({
		status: "active",
		workspace: { id: WS },
	});
	uploadFileMock.mockReset();
	uploadFileMock.mockImplementation(
		async (bucket: string, key: string) => `${PUBLIC_BASE}/${bucket}/${key}`,
	);
	vi.stubEnv("STORAGE_DRIVER", "aws_s3");
	vi.stubEnv("STORAGE_REGION", "eu-south-1");
	vi.stubEnv("STORAGE_BUCKET", "sb12-media-test-eu-south-1");
	installAdmin();
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("POST attachments response (BORD-1109)", () => {
	it("flag off: unchanged fields plus previewUrl equal to publicUrl", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "");
		const response = await upload();
		expect(response.status).toBe(200);
		const body = (await response.json()) as Record<string, unknown>;
		const [bucket, key] = uploadFileMock.mock.calls[0] as [string, string];
		const publicUrl = `${PUBLIC_BASE}/${bucket}/${key}`;
		expect(Object.keys(body)).toEqual([
			"publicUrl",
			"previewUrl",
			"mediaType",
			"filename",
			"contentType",
			"sizeBytes",
		]);
		expect(body).toEqual({
			publicUrl,
			previewUrl: publicUrl,
			mediaType: "image",
			filename: "photo.jpg",
			contentType: "image/jpeg",
			sizeBytes: 3,
		});
	});

	it("flag on: previewUrl is the media route; publicUrl stays the stored reference", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		const response = await upload();
		const body = (await response.json()) as Record<string, string>;
		const [bucket, key] = uploadFileMock.mock.calls[0] as [string, string];
		expect(body.publicUrl).toBe(`${PUBLIC_BASE}/${bucket}/${key}`);
		expect(body.previewUrl).toBe(`/api/media/${bucket}/${key}`);
		expect(key.startsWith(`attachments/${WS}/${CONVERSATION_ID}/`)).toBe(true);
	});
});
