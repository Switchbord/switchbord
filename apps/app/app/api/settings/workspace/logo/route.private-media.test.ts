// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// BORD-1128: with STORAGE_PRIVATE_MEDIA=true the bucket is private, so the
// canonical S3 URL of a workspace logo 403s in the browser. The route keeps
// storing the canonical URL (DB + asset_files) and hands the UI the authorized
// /api/media path: the POST preview and the GET read by settings-general.
// Flag off: both responses are unchanged.
const createAdminClientMock = vi.hoisted(() => vi.fn());
const requireAccessMock = vi.hoisted(() => vi.fn());
const uploadFileMock = vi.hoisted(() => vi.fn());
const deleteFileMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/database", () => ({ createAdminClient: createAdminClientMock }));
vi.mock("@/lib/settings-auth", () => ({
	requireWorkspaceSettingsAccess: requireAccessMock,
}));
vi.mock("@repo/observability/error", () => ({ captureException: vi.fn() }));
vi.mock("@repo/storage", () => ({
	deleteFile: deleteFileMock,
	IMAGE_SIZES: {
		logo: { width: 512, height: 512 },
		logoThumb: { width: 64, height: 64 },
	},
	isAllowedType: () => true,
	isImageType: () => true,
	MAX_FILE_SIZES: {},
	processImage: async () => ({
		buffer: Buffer.from("webp-bytes"),
		contentType: "image/webp",
		ext: "webp",
	}),
	uploadFile: uploadFileMock,
}));

import { DELETE, GET, POST } from "./route";

const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const PHYSICAL = "sb12-media-test-eu-south-1";
const S3_BASE = `https://${PHYSICAL}.s3.eu-south-1.amazonaws.com`;
const LOGO_URL = `${S3_BASE}/workspace-logos/${WS}/logo.webp`;
const THUMB_URL = `${S3_BASE}/workspace-logos/${WS}/logo-thumb.webp`;
const LOGO_ROUTE = `/api/media/workspace-logos/${WS}/logo.webp`;
const THUMB_ROUTE = `/api/media/workspace-logos/${WS}/logo-thumb.webp`;

type StoredLogo = { logo_url: string | null; logo_thumb_url: string | null };
type Call = { table: string; op: string; args: unknown[] };

const installAdmin = (stored: StoredLogo | null) => {
	const calls: Call[] = [];
	createAdminClientMock.mockReturnValue({
		from: (table: string) => {
			const builder: Record<string, unknown> = {};
			for (const op of ["select", "eq", "update", "insert", "delete"]) {
				builder[op] = (...args: unknown[]) => {
					calls.push({ table, op, args });
					return builder;
				};
			}
			builder.single = async () => ({ data: stored, error: null });
			// biome-ignore lint/suspicious/noThenProperty: supabase query builder is thenable
			builder.then = (resolve: (value: unknown) => unknown) =>
				resolve({ data: null, error: null });
			return builder;
		},
	});
	return calls;
};

const firstArg = (calls: Call[], table: string, op: string) =>
	calls.find((call) => call.table === table && call.op === op)?.args[0];

const postLogo = async () => {
	const form = new FormData();
	form.append(
		"file",
		new File([new Uint8Array([1, 2, 3])], "logo.png", { type: "image/png" }),
	);
	const response = await POST(
		new Request("https://app.switchbord.ai/api/settings/workspace/logo", {
			method: "POST",
			body: form,
		}),
	);
	return { response, body: await response.json() };
};

beforeEach(() => {
	vi.stubEnv("STORAGE_DRIVER", "aws_s3");
	vi.stubEnv("STORAGE_REGION", "eu-south-1");
	vi.stubEnv("STORAGE_BUCKET", PHYSICAL);
	vi.stubEnv("STORAGE_PUBLIC_URL", "");
	vi.stubEnv("STORAGE_ENDPOINT", "");
	vi.stubEnv("STORAGE_LEGACY_PUBLIC_URLS", "");
	requireAccessMock.mockResolvedValue({ workspaceId: WS, userId: "user-1" });
	uploadFileMock.mockReset();
	uploadFileMock.mockImplementation(
		async (bucket: string, key: string) => `${S3_BASE}/${bucket}/${key}`,
	);
	deleteFileMock.mockReset();
	deleteFileMock.mockResolvedValue(undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
});

describe("workspace logo route under private media (BORD-1128)", () => {
	it("flag on: POST stores the canonical URLs and returns /api/media paths", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		const calls = installAdmin(null);
		const { response, body } = await postLogo();
		expect(response.status).toBe(200);
		expect(body).toEqual({ logoUrl: LOGO_ROUTE, thumbUrl: THUMB_ROUTE });
		expect(firstArg(calls, "workspaces", "update")).toEqual({
			logo_url: LOGO_URL,
			logo_thumb_url: THUMB_URL,
		});
		expect(firstArg(calls, "asset_files", "insert")).toMatchObject({
			bucket: "workspace-logos",
			storage_key: `${WS}/logo.webp`,
			public_url: LOGO_URL,
			thumb_url: THUMB_URL,
		});
	});

	it("flag on: GET maps the stored URLs read by the settings preview", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		installAdmin({ logo_url: LOGO_URL, logo_thumb_url: THUMB_URL });
		const response = await GET();
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			logo_url: LOGO_ROUTE,
			logo_thumb_url: THUMB_ROUTE,
		});
	});

	it("flag on: GET without a logo still returns nulls", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		installAdmin(null);
		const response = await GET();
		expect(await response.text()).toBe(
			JSON.stringify({ logo_url: null, logo_thumb_url: null }),
		);
	});

	it("flag off: POST and GET return the stored URLs unchanged", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "false");
		installAdmin(null);
		const { body } = await postLogo();
		expect(body).toEqual({ logoUrl: LOGO_URL, thumbUrl: THUMB_URL });

		installAdmin({ logo_url: LOGO_URL, logo_thumb_url: THUMB_URL });
		const response = await GET();
		expect(await response.text()).toBe(
			JSON.stringify({ logo_url: LOGO_URL, logo_thumb_url: THUMB_URL }),
		);
	});

	it("flag on: DELETE still removes the logo objects and clears the columns", async () => {
		vi.stubEnv("STORAGE_PRIVATE_MEDIA", "true");
		const calls = installAdmin({
			logo_url: LOGO_URL,
			logo_thumb_url: THUMB_URL,
		});
		const response = await DELETE();
		expect(response.status).toBe(200);
		expect(deleteFileMock).toHaveBeenCalledWith(
			"workspace-logos",
			`${WS}/logo.webp`,
		);
		expect(deleteFileMock).toHaveBeenCalledWith(
			"workspace-logos",
			`${WS}/logo-thumb.webp`,
		);
		expect(firstArg(calls, "workspaces", "update")).toEqual({
			logo_url: null,
			logo_thumb_url: null,
		});
	});
});
