// @vitest-environment node
import crypto from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// BORD-1128: contact avatars live in the private bucket under
// STORAGE_PRIVATE_MEDIA=true. The route keeps storing the canonical URL and
// returns the authorized /api/media path; DELETE still finds the stored key.
const authMock = vi.hoisted(() => vi.fn());
const accessMock = vi.hoisted(() => vi.fn());
const createAdminClientMock = vi.hoisted(() => vi.fn());
const uploadFileMock = vi.hoisted(() => vi.fn());
const deleteFileMock = vi.hoisted(() => vi.fn());
const getPublicUrlMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("@/lib/operator-access", () => ({
	resolveOperatorWorkspaceAccessForRequest: accessMock,
}));
vi.mock("@repo/database", () => ({ createAdminClient: createAdminClientMock }));
vi.mock("@repo/storage", () => ({
	deleteFile: deleteFileMock,
	getPublicUrl: getPublicUrlMock,
	uploadFile: uploadFileMock,
}));
vi.mock("sharp", () => {
	const chain: Record<string, unknown> = {};
	for (const step of ["rotate", "resize", "jpeg"]) chain[step] = () => chain;
	chain.toBuffer = async () => Buffer.from("jpeg-bytes");
	return { default: () => chain };
});

import { DELETE, POST } from "./route";

const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const CONTACT = "7d6c5b4a-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
const S3_BASE =
	"https://sb12-media-test-eu-south-1.s3.eu-south-1.amazonaws.com";
const HASH = crypto
	.createHash("sha1")
	.update(Buffer.from("jpeg-bytes"))
	.digest("hex")
	.slice(0, 12);
const KEY = `contacts/${WS}/${CONTACT}/avatar-${HASH}.jpg`;
const STORED_URL = `${S3_BASE}/workspace-attachments/${KEY}`;
const ROUTE_URL = `/api/media/workspace-attachments/${KEY}`;

type Call = { op: string; args: unknown[] };

const installAdmin = (avatarUrl: string | null) => {
	const calls: Call[] = [];
	const builder: Record<string, unknown> = {};
	for (const op of ["select", "eq", "update"]) {
		builder[op] = (...args: unknown[]) => {
			calls.push({ op, args });
			return builder;
		};
	}
	builder.single = async () => ({
		data: { id: CONTACT, workspace_id: WS, avatar_url: avatarUrl },
		error: null,
	});
	// biome-ignore lint/suspicious/noThenProperty: supabase query builder is thenable
	builder.then = (resolve: (value: unknown) => unknown) =>
		resolve({ data: null, error: null });
	createAdminClientMock.mockReturnValue({ from: () => builder });
	return calls;
};

const context = { params: Promise.resolve({ contactId: CONTACT }) };

const postAvatar = async () => {
	const form = new FormData();
	form.append(
		"file",
		new File([new Uint8Array([1, 2, 3])], "a.png", { type: "image/png" }),
	);
	const response = await POST(
		new Request(`https://app.switchbord.ai/api/contacts/${CONTACT}/avatar`, {
			method: "POST",
			body: form,
		}) as never,
		context,
	);
	return { response, body: await response.json() };
};

beforeEach(() => {
	vi.stubEnv("STORAGE_DRIVER", "aws_s3");
	vi.stubEnv("STORAGE_REGION", "eu-south-1");
	vi.stubEnv("STORAGE_BUCKET", "sb12-media-test-eu-south-1");
	vi.stubEnv("STORAGE_PUBLIC_URL", "");
	vi.stubEnv("STORAGE_ENDPOINT", "");
	vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", "");
	authMock.mockResolvedValue({
		userId: "user-1",
		user: { email: "operator@example.test", email_confirmed_at: "2026-01-01" },
	});
	accessMock.mockResolvedValue({ status: "active", workspace: { id: WS } });
	uploadFileMock.mockReset();
	uploadFileMock.mockResolvedValue(undefined);
	deleteFileMock.mockReset();
	deleteFileMock.mockResolvedValue(undefined);
	getPublicUrlMock.mockImplementation(
		(bucket: string, key: string) => `${S3_BASE}/${bucket}/${key}`,
	);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("contact avatar route under private media (BORD-1128)", () => {
	it("flag on: stores the canonical URL and returns the /api/media path", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		const calls = installAdmin(null);
		const { response, body } = await postAvatar();
		expect(response.status).toBe(200);
		expect(body).toEqual({ avatar_url: ROUTE_URL });
		expect(uploadFileMock).toHaveBeenCalledWith(
			"workspace-attachments",
			KEY,
			expect.any(Buffer),
			"image/jpeg",
			expect.any(Object),
		);
		expect(calls.find((call) => call.op === "update")?.args[0]).toMatchObject({
			avatar_url: STORED_URL,
		});
	});

	it("flag off: returns the stored URL unchanged", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "false");
		installAdmin(null);
		const { body } = await postAvatar();
		expect(body).toEqual({ avatar_url: STORED_URL });
	});

	it("flag on: DELETE still derives the storage key from the stored URL", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		installAdmin(STORED_URL);
		const response = await DELETE(new Request("https://x") as never, context);
		expect(response.status).toBe(200);
		expect(deleteFileMock).toHaveBeenCalledWith("workspace-attachments", KEY);
	});
});
