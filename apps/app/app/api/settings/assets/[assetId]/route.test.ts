// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// BORD-1130: DELETE mapped only Error("unauthenticated"); Error("forbidden")
// from requireWorkspaceSettingsAccess() fell through to 500 delete_failed and
// was reported to Sentry. Auth errors are 401/403 and never reported; any
// other failure keeps 500 delete_failed and is still reported.
const createAdminClientMock = vi.hoisted(() => vi.fn());
const requireAccessMock = vi.hoisted(() => vi.fn());
const captureExceptionMock = vi.hoisted(() => vi.fn());
const deleteFileMock = vi.hoisted(() => vi.fn());

vi.mock("@repo/database", () => ({ createAdminClient: createAdminClientMock }));
vi.mock("@/lib/settings-auth", () => ({
	requireWorkspaceSettingsAccess: requireAccessMock,
}));
vi.mock("@repo/observability/error", () => ({
	captureException: captureExceptionMock,
}));
vi.mock("@repo/storage", () => ({ deleteFile: deleteFileMock }));

import { DELETE } from "./route";

const callDelete = () =>
	DELETE(
		new Request("https://app.switchbord.ai/api/settings/assets/asset-1", {
			method: "DELETE",
		}),
		{ params: Promise.resolve({ assetId: "asset-1" }) },
	);

beforeEach(() => {
	createAdminClientMock.mockReset();
	requireAccessMock.mockReset();
	captureExceptionMock.mockReset();
	deleteFileMock.mockReset();
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("DELETE /api/settings/assets/[assetId] auth errors (BORD-1130)", () => {
	it.each<[string, number]>([
		["unauthenticated", 401],
		["forbidden", 403],
	])("maps %s to %i without reporting to Sentry", async (message, status) => {
		requireAccessMock.mockRejectedValue(new Error(message));
		const response = await callDelete();
		expect(response.status).toBe(status);
		await expect(response.json()).resolves.toEqual({ error: message });
		expect(captureExceptionMock).not.toHaveBeenCalled();
		expect(createAdminClientMock).not.toHaveBeenCalled();
		expect(deleteFileMock).not.toHaveBeenCalled();
	});

	it("keeps 500 delete_failed and reports any other error", async () => {
		const failure = new Error("database unavailable");
		requireAccessMock.mockRejectedValue(failure);
		const response = await callDelete();
		expect(response.status).toBe(500);
		await expect(response.json()).resolves.toEqual({ error: "delete_failed" });
		expect(captureExceptionMock).toHaveBeenCalledWith(failure);
	});
});
