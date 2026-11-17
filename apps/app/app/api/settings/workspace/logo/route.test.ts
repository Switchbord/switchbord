// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// BORD-1130: requireWorkspaceSettingsAccess() throws Error("unauthenticated")
// (no session) or Error("forbidden") (no active membership, or a role without
// workspaceSettings). Both are expected outcomes: the route answers 401/403
// and does not report them to Sentry. Before the fix GET returned 500
// internal_error for both, and POST/DELETE returned 500 for forbidden. Any
// other failure keeps the handler's own 500 body and is still reported.
const createAdminClientMock = vi.hoisted(() => vi.fn());
const requireAccessMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());
const deleteFileMock = vi.hoisted(() => vi.fn());
const uploadFileMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/database", () => ({ createAdminClient: createAdminClientMock }));
vi.mock("@/lib/settings-auth", () => ({
	requireWorkspaceSettingsAccess: requireAccessMock,
}));
vi.mock("@repo/observability/error", () => ({
	captureException: captureExceptionMock,
}));
vi.mock("@repo/storage", () => ({
	deleteFile: deleteFileMock,
	IMAGE_SIZES: {
		logo: { width: 512, height: 512 },
		logoThumb: { width: 64, height: 64 },
	},
	isAllowedType: () => true,
	isImageType: () => true,
	MAX_FILE_SIZES: {},
	processImage: vi.fn(),
	uploadFile: uploadFileMock,
}));

import { DELETE, GET, POST } from "./route";

type Method = "GET" | "POST" | "DELETE";

const postRequest = () => {
	const form = new FormData();
	form.append(
		"file",
		new File([new Uint8Array([1, 2, 3])], "logo.png", { type: "image/png" }),
	);
	return new Request("https://app.switchbord.ai/api/settings/workspace/logo", {
		method: "POST",
		body: form,
	});
};

const call = (method: Method): Promise<Response> => {
	if (method === "GET") return GET();
	if (method === "POST") return POST(postRequest());
	return DELETE();
};

const methods: Method[] = ["GET", "POST", "DELETE"];

beforeEach(() => {
	createAdminClientMock.mockReset();
	requireAccessMock.mockReset();
	captureExceptionMock.mockReset();
	deleteFileMock.mockReset();
	uploadFileMock.mockReset();
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("/api/settings/workspace/logo auth errors (BORD-1130)", () => {
	it.each(
		methods.flatMap(
			(method): Array<[Method, string, number]> => [
				[method, "unauthenticated", 401],
				[method, "forbidden", 403],
			],
		),
	)("%s maps %s to %i without reporting to Sentry", async (method, message, status) => {
		requireAccessMock.mockRejectedValue(new Error(message));
		const response = await call(method);
		expect(response.status).toBe(status);
		await expect(response.json()).resolves.toEqual({ error: message });
		expect(captureExceptionMock).not.toHaveBeenCalled();
		expect(createAdminClientMock).not.toHaveBeenCalled();
		expect(uploadFileMock).not.toHaveBeenCalled();
		expect(deleteFileMock).not.toHaveBeenCalled();
	});

	it.each<[Method, string]>([
		["GET", "internal_error"],
		["POST", "upload_failed"],
		["DELETE", "remove_failed"],
	])("%s keeps its 500 %s body and reports any other error", async (method, body) => {
		const failure = new Error("database unavailable");
		requireAccessMock.mockRejectedValue(failure);
		const response = await call(method);
		expect(response.status).toBe(500);
		await expect(response.json()).resolves.toEqual({ error: body });
		expect(captureExceptionMock).toHaveBeenCalledWith(failure);
	});
});
