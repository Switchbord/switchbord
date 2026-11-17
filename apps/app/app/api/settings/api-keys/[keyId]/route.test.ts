// BORD-1120: the settings UI revokes/deletes API keys through this app route,
// which checks the operator session and calls the database adapter directly
// with the session's workspace. It never calls the public
// DELETE /api/v1/keys/[keyId] route, so removing that route's header-trust
// path must not affect it.

import { beforeEach, describe, expect, it, vi } from "vitest";

const requireApiKeysAccessMock = vi.hoisted(() => vi.fn());
const revokeApiKeyMock = vi.hoisted(() => vi.fn());
const deleteApiKeyMock = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings-auth", () => ({
	requireApiKeysAccess: requireApiKeysAccessMock,
}));

vi.mock("@repo/database", () => ({
	deleteApiKey: deleteApiKeyMock,
	revokeApiKey: revokeApiKeyMock,
}));

import { DELETE } from "./route";

const callDelete = (
	keyId: string,
	options: { readonly mode?: "delete"; readonly headers?: HeadersInit } = {},
) => {
	const url = new URL(
		`https://app.switchbord.ai/api/settings/api-keys/${keyId}`,
	);
	if (options.mode) {
		url.searchParams.set("mode", options.mode);
	}
	return DELETE(
		new Request(url, { method: "DELETE", headers: options.headers }),
		{
			params: Promise.resolve({ keyId }),
		},
	);
};

describe("DELETE /api/settings/api-keys/[keyId]", () => {
	beforeEach(() => {
		requireApiKeysAccessMock.mockReset().mockResolvedValue({
			role: "admin",
			userId: "user-1",
			workspaceId: "ws-1",
		});
		revokeApiKeyMock
			.mockReset()
			.mockImplementation(async (keyId: string, workspaceId: string) => ({
				id: keyId,
				workspaceId,
				revokedAt: "2026-01-02T00:00:00.000Z",
			}));
		deleteApiKeyMock.mockReset().mockResolvedValue(undefined);
	});

	it("revokes the key in the session's workspace", async () => {
		const response = await callDelete("key-1");

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({
			key: {
				id: "key-1",
				workspaceId: "ws-1",
				revokedAt: "2026-01-02T00:00:00.000Z",
			},
		});
		expect(revokeApiKeyMock).toHaveBeenCalledWith("key-1", "ws-1");
		expect(deleteApiKeyMock).not.toHaveBeenCalled();
	});

	it("hard-deletes the key in the session's workspace with ?mode=delete", async () => {
		const response = await callDelete("key-1", { mode: "delete" });

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ deleted: true });
		expect(deleteApiKeyMock).toHaveBeenCalledWith("key-1", "ws-1");
		expect(revokeApiKeyMock).not.toHaveBeenCalled();
	});

	it("ignores client-supplied workspace/actor headers", async () => {
		const headers = { "x-workspace-id": "ws-2", "x-actor-id": "user-2" };

		await callDelete("key-1", { headers });
		await callDelete("key-1", { mode: "delete", headers });

		expect(revokeApiKeyMock).toHaveBeenCalledWith("key-1", "ws-1");
		expect(deleteApiKeyMock).toHaveBeenCalledWith("key-1", "ws-1");
	});

	it("returns 401 without a session and touches nothing", async () => {
		requireApiKeysAccessMock.mockRejectedValue(new Error("unauthenticated"));

		const revoke = await callDelete("key-1");
		const hardDelete = await callDelete("key-1", { mode: "delete" });

		expect(revoke.status).toBe(401);
		expect(hardDelete.status).toBe(401);
		expect(revokeApiKeyMock).not.toHaveBeenCalled();
		expect(deleteApiKeyMock).not.toHaveBeenCalled();
	});

	it("returns 403 for a session without API-key access and touches nothing", async () => {
		requireApiKeysAccessMock.mockRejectedValue(new Error("forbidden"));

		const revoke = await callDelete("key-1");
		const hardDelete = await callDelete("key-1", { mode: "delete" });

		expect(revoke.status).toBe(403);
		expect(hardDelete.status).toBe(403);
		expect(revokeApiKeyMock).not.toHaveBeenCalled();
		expect(deleteApiKeyMock).not.toHaveBeenCalled();
	});
});
