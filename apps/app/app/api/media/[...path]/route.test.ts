// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const authMock = vi.hoisted(() => vi.fn());
const getWorkspaceRoleMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/auth/server", () => ({ auth: authMock }));
vi.mock("@repo/database", () => ({ getWorkspaceRole: getWorkspaceRoleMock }));
vi.mock("@repo/observability/error", () => ({
	captureException: captureExceptionMock,
}));

import { resetStorageClientForTests } from "@repo/storage";
import { clearMediaMembershipCacheForTests } from "@/lib/media-membership";
import { GET } from "./route";

const WS = "3f1c2b8e-1d2a-4c5b-9e7f-0a1b2c3d4e5f";
const OTHER_WS = "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const BUCKET = "sb12-media-test-eu-south-1";
const KEY = `${WS}/2026-07-08/wamid.HBgM-abc123de.jpg`;

const call = (path: string[]) =>
	GET(new Request(`http://localhost/api/media/${path.join("/")}`), {
		params: Promise.resolve({ path }),
	});

describe("GET /api/media/[...path] (BORD-1109)", () => {
	beforeEach(() => {
		vi.stubEnv("STORAGE_DRIVER", "aws_s3");
		vi.stubEnv("STORAGE_REGION", "eu-south-1");
		vi.stubEnv("STORAGE_BUCKET", BUCKET);
		// Dummy, non-functional credentials: presigning is pure computation.
		vi.stubEnv("STORAGE_ACCESS_KEY", "test-access-key-id");
		vi.stubEnv("STORAGE_SECRET_KEY", "test-secret-value");
		vi.stubEnv("STORAGE_ENDPOINT", "");
		vi.stubEnv("STORAGE_PUBLIC_URL", "");
		vi.stubEnv("STORAGE_MEDIA_URL_TTL_SECONDS", "");
		resetStorageClientForTests();
		clearMediaMembershipCacheForTests();
		authMock.mockReset();
		getWorkspaceRoleMock.mockReset();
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

	it("401s without a session", async () => {
		authMock.mockResolvedValue({ userId: null });
		const response = await call(["message-media", ...KEY.split("/")]);
		expect(response.status).toBe(401);
		expect(response.headers.get("Cache-Control")).toBe("no-store");
		expect(getWorkspaceRoleMock).not.toHaveBeenCalled();
	});

	it("302s a member to a short-lived presigned GET with private caching", async () => {
		const response = await call(["message-media", ...KEY.split("/")]);
		expect(response.status).toBe(302);
		expect(getWorkspaceRoleMock).toHaveBeenCalledWith("user-1", WS);
		expect(response.headers.get("Cache-Control")).toBe("private, max-age=150");
		expect(response.headers.get("Vary")).toBe("Cookie");
		const location = new URL(response.headers.get("Location") ?? "");
		expect(location.host).toBe(`${BUCKET}.s3.eu-south-1.amazonaws.com`);
		expect(decodeURIComponent(location.pathname)).toBe(`/message-media/${KEY}`);
		expect(location.searchParams.get("X-Amz-Expires")).toBe("600");
		expect(location.searchParams.get("response-cache-control")).toBe(
			"private, max-age=600",
		);
	});

	it("honours STORAGE_MEDIA_URL_TTL_SECONDS", async () => {
		vi.stubEnv("STORAGE_MEDIA_URL_TTL_SECONDS", "300");
		const response = await call(["message-media", ...KEY.split("/")]);
		expect(response.headers.get("Cache-Control")).toBe("private, max-age=75");
		const location = new URL(response.headers.get("Location") ?? "");
		expect(location.searchParams.get("X-Amz-Expires")).toBe("300");
	});

	it("denies cross-workspace reads with a 404 and no redirect", async () => {
		const foreignKey = `attachments/${OTHER_WS}/conv-1/file.pdf`;
		const response = await call([
			"workspace-attachments",
			...foreignKey.split("/"),
		]);
		expect(response.status).toBe(404);
		expect(response.headers.get("Location")).toBeNull();
		expect(getWorkspaceRoleMock).toHaveBeenCalledWith("user-1", OTHER_WS);
	});

	it("404s for non-media buckets and keys without a workspace", async () => {
		const csv = await call(["contact-imports", WS, "import-1", "list.csv"]);
		expect(csv.status).toBe(404);
		const orphan = await call(["message-media", "photo.jpeg"]);
		expect(orphan.status).toBe(404);
		const traversal = await call(["message-media", WS, "..", "x.jpg"]);
		expect(traversal.status).toBe(404);
		expect(getWorkspaceRoleMock).not.toHaveBeenCalled();
	});

	it("serves workspace logos and ignores the upload preview's cache-bust query (BORD-1128)", async () => {
		const path = ["workspace-logos", WS, "logo.webp"];
		const response = await GET(
			new Request(
				`http://localhost/api/media/${path.join("/")}?v=1763380000000`,
			),
			{ params: Promise.resolve({ path }) },
		);
		expect(response.status).toBe(302);
		expect(getWorkspaceRoleMock).toHaveBeenCalledWith("user-1", WS);
		const location = new URL(response.headers.get("Location") ?? "");
		expect(decodeURIComponent(location.pathname)).toBe(
			`/workspace-logos/${WS}/logo.webp`,
		);
		expect(location.searchParams.has("v")).toBe(false);
	});

	it("authorizes contact avatar keys by their workspace segment (BORD-1128)", async () => {
		const contactId = "7d6c5b4a-3e2f-4a1b-9c8d-7e6f5a4b3c2d";
		const avatar = ["contacts", WS, contactId, "avatar-0123456789ab.jpg"];
		const response = await call(["workspace-attachments", ...avatar]);
		expect(response.status).toBe(302);
		expect(getWorkspaceRoleMock).toHaveBeenCalledWith("user-1", WS);
		const foreign = await call([
			"workspace-attachments",
			"contacts",
			OTHER_WS,
			contactId,
			"avatar-0123456789ab.jpg",
		]);
		expect(foreign.status).toBe(404);
	});
});
