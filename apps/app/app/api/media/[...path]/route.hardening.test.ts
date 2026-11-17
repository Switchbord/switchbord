// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// BORD-1109 review follow-ups (PR #1605): membership cache semantics, the
// 500 path, decoded catch-all segments, MinIO-mode 404, download-only types.
const authMock = vi.hoisted(() => vi.fn());
const getWorkspaceRoleMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("@repo/database", () => ({ getWorkspaceRole: getWorkspaceRoleMock }));
vi.mock("@repo/observability/error", () => ({
	captureException: captureExceptionMock,
}));

import { resetStorageClientForTests } from "@repo/storage";
import {
	clearMediaMembershipCacheForTests,
	isWorkspaceMemberCached,
	MEDIA_MEMBERSHIP_CACHE_MAX,
	MEDIA_MEMBERSHIP_CACHE_TTL_MS,
	mediaMembershipCacheSizeForTests,
} from "@/lib/media-membership";
import { GET } from "./route";

const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const BUCKET = "sb12-media-test-eu-south-1";
const KEY = `${WS}/2026-07-08/wamid.HBgM-abc123de.jpg`;

const call = (path: string[]) =>
	GET(new Request("http://localhost/api/media/x"), {
		params: Promise.resolve({ path }),
	});

beforeEach(() => {
	vi.stubEnv("STORAGE_DRIVER", "aws_s3");
	vi.stubEnv("STORAGE_REGION", "eu-south-1");
	vi.stubEnv("STORAGE_BUCKET", BUCKET);
	// Dummy, non-functional credentials: presigning is pure computation.
	vi.stubEnv("STORAGE_ACCESS_KEY", "test-access-key-id");
	vi.stubEnv("STORAGE_SECRET_KEY", "test-secret-value");
	vi.stubEnv("STORAGE_ENDPOINT", "");
	vi.stubEnv("STORAGE_PUBLIC_URL", "");
	vi.stubEnv("STORAGE_PRIVATE_MEDIA", "");
	resetStorageClientForTests();
	clearMediaMembershipCacheForTests();
	authMock.mockReset();
	getWorkspaceRoleMock.mockReset();
	captureExceptionMock.mockReset();
	authMock.mockResolvedValue({ userId: "user-1" });
	getWorkspaceRoleMock.mockImplementation(
		async (_userId: string, workspaceId: string) =>
			workspaceId === WS ? "agent" : null,
	);
});

afterEach(() => {
	vi.unstubAllEnvs();
	resetStorageClientForTests();
});

describe("membership cache", () => {
	it("caches positive answers for the TTL only", async () => {
		const t0 = 1_000_000;
		expect(await isWorkspaceMemberCached("user-1", WS, t0)).toBe(true);
		expect(await isWorkspaceMemberCached("user-1", WS, t0 + 1000)).toBe(true);
		expect(getWorkspaceRoleMock).toHaveBeenCalledTimes(1);
		await isWorkspaceMemberCached(
			"user-1",
			WS,
			t0 + MEDIA_MEMBERSHIP_CACHE_TTL_MS + 1,
		);
		expect(getWorkspaceRoleMock).toHaveBeenCalledTimes(2);
	});

	it("never caches denials, and a revoked member is denied after the TTL", async () => {
		const other = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
		expect(await isWorkspaceMemberCached("user-1", other)).toBe(false);
		expect(await isWorkspaceMemberCached("user-1", other)).toBe(false);
		expect(getWorkspaceRoleMock).toHaveBeenCalledTimes(2);

		const t0 = 2_000_000;
		await isWorkspaceMemberCached("user-1", WS, t0);
		getWorkspaceRoleMock.mockResolvedValue(null);
		expect(
			await isWorkspaceMemberCached(
				"user-1",
				WS,
				t0 + MEDIA_MEMBERSHIP_CACHE_TTL_MS + 1,
			),
		).toBe(false);
	});

	it("resets when the cache reaches its size cap", async () => {
		getWorkspaceRoleMock.mockResolvedValue("agent");
		for (let i = 0; i < MEDIA_MEMBERSHIP_CACHE_MAX; i += 1) {
			await isWorkspaceMemberCached(`user-${i}`, WS);
		}
		expect(mediaMembershipCacheSizeForTests()).toBe(MEDIA_MEMBERSHIP_CACHE_MAX);
		await isWorkspaceMemberCached("user-overflow", WS);
		expect(mediaMembershipCacheSizeForTests()).toBe(1);
	});
});

describe("GET /api/media edge cases", () => {
	it("encodes decoded catch-all segments correctly in the presigned URL", async () => {
		// Next decodes each segment: /assets/<ws>/a%20b%23c.png -> "a b#c.png".
		const response = await call([
			"workspace-assets",
			"assets",
			WS,
			"a b#c.png",
		]);
		expect(response.status).toBe(302);
		const location = new URL(response.headers.get("Location") ?? "");
		expect(location.pathname).toBe(
			`/workspace-assets/assets/${WS}/a%20b%23c.png`,
		);
		expect(
			location.searchParams.get("response-content-disposition"),
		).toBeNull();
	});

	it("serves non-media types as downloads", async () => {
		const response = await call([
			"workspace-attachments",
			"attachments",
			WS,
			"conv-1",
			"page.html",
		]);
		const location = new URL(response.headers.get("Location") ?? "");
		expect(location.searchParams.get("response-content-disposition")).toBe(
			"attachment",
		);
	});

	it("404s in plain MinIO mode with the flag off", async () => {
		vi.stubEnv("STORAGE_DRIVER", "s3_compatible");
		vi.stubEnv("STORAGE_BUCKET", "");
		const response = await call(["message-media", ...KEY.split("/")]);
		expect(response.status).toBe(404);
		expect(getWorkspaceRoleMock).not.toHaveBeenCalled();
	});

	it("returns a generic 500 and reports when presigning fails", async () => {
		vi.stubEnv("STORAGE_REGION", "");
		const response = await call(["message-media", ...KEY.split("/")]);
		expect(response.status).toBe(500);
		expect(response.headers.get("Cache-Control")).toBe("no-store");
		expect(await response.json()).toEqual({ error: "media_unavailable" });
		expect(captureExceptionMock).toHaveBeenCalledTimes(1);
	});
});
